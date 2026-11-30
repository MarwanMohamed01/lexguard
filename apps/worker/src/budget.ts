// The daily Neuron budget, per account and per tenant, and the kill switch (threats T15, T16;
// M7 step 6, D66).
//
// Workers AI's free Neurons are one pot per account per day. Since M4 every model call reserves
// its worst case in `neuron_budget` (one row per UTC day) and settles the real cost afterwards.
// That stops the ACCOUNT from overspending, but one tenant (or one stolen key) could still use the
// whole day and stop every other tenant. So each reservation now also has to fit the tenant's own
// daily share (`tenant_neuron_budget`), and both rows change together or not at all.
//
// The kill switch (`KILL_SWITCH = "on"` in wrangler vars) stops all new model work at once: no
// reservation succeeds, running jobs stop at their next model call and are marked `kill_switch`,
// and the start endpoints answer 503 (index.ts).

/** Account-wide Neurons a day for extraction and reviews (the rest of the free 10,000 is margin). */
export const DAILY_EXTRACT_NEURONS = 6_000;
/** One tenant's share of that, unless `TENANT_DAILY_NEURONS` says otherwise. */
export const TENANT_DAILY_NEURONS = 3_000;

export interface BudgetLimits {
  /** Account-wide cap per UTC day. */
  total: number;
  /** One tenant's cap per UTC day. */
  perTenant: number;
  /** True: no model work at all. */
  killSwitch: boolean;
}

export const DEFAULT_LIMITS: BudgetLimits = {
  total: DAILY_EXTRACT_NEURONS,
  perTenant: TENANT_DAILY_NEURONS,
  killSwitch: false,
};

/** The limits a deployment configured. Anything unparsable falls back to the safe default. */
export function limitsFrom(env: {
  KILL_SWITCH?: string | undefined;
  TENANT_DAILY_NEURONS?: string | undefined;
}): BudgetLimits {
  const share = Number(env.TENANT_DAILY_NEURONS);
  return {
    total: DAILY_EXTRACT_NEURONS,
    perTenant:
      env.TENANT_DAILY_NEURONS !== undefined &&
      env.TENANT_DAILY_NEURONS.trim() !== "" &&
      Number.isFinite(share) &&
      share >= 0
        ? Math.min(share, DAILY_EXTRACT_NEURONS)
        : TENANT_DAILY_NEURONS,
    // Anything but an explicit "off" or empty value stops: a typo must not leave it running.
    killSwitch: !["", "off"].includes((env.KILL_SWITCH ?? "").trim().toLowerCase()),
  };
}

export type BudgetRefusal = "daily_budget" | "tenant_budget" | "kill_switch";

/**
 * Reserves `estimate` Neurons for one model call of `tenant` on `day`, in the account row AND the
 * tenant row, atomically: the tenant row moves only if both caps hold, and the account row moves
 * only if the tenant row just moved (`changes()` of the previous statement, same transaction).
 * Returns null when reserved, else why not.
 */
export async function reserveNeurons(
  db: D1Database,
  tenant: string,
  day: string,
  estimate: number,
  limits: BudgetLimits,
): Promise<BudgetRefusal | null> {
  if (limits.killSwitch) return "kill_switch";
  const results = await db.batch([
    db.prepare("INSERT OR IGNORE INTO neuron_budget (day, neurons) VALUES (?, 0)").bind(day),
    db
      .prepare(
        "INSERT OR IGNORE INTO tenant_neuron_budget (tenant_id, day, neurons) VALUES (?, ?, 0)",
      )
      .bind(tenant, day),
    db
      .prepare(
        `UPDATE tenant_neuron_budget SET neurons = neurons + ?
         WHERE tenant_id = ? AND day = ? AND neurons + ? <= ?
           AND (SELECT neurons FROM neuron_budget WHERE day = ?) + ? <= ?`,
      )
      .bind(estimate, tenant, day, estimate, limits.perTenant, day, estimate, limits.total),
    db
      .prepare("UPDATE neuron_budget SET neurons = neurons + ? WHERE day = ? AND changes() = 1")
      .bind(estimate, day),
  ]);
  if (results[3]?.meta.changes === 1) return null;
  const row = await db
    .prepare("SELECT neurons FROM neuron_budget WHERE day = ?")
    .bind(day)
    .first<{ neurons: number }>();
  return (row?.neurons ?? 0) + estimate > limits.total ? "daily_budget" : "tenant_budget";
}

/** Statements that correct a reservation by `delta` (actual - estimate) in both rows. */
export function settleStatements(
  db: D1Database,
  tenant: string,
  day: string,
  delta: number,
): D1PreparedStatement[] {
  return [
    db
      .prepare("UPDATE neuron_budget SET neurons = max(0, neurons + ?) WHERE day = ?")
      .bind(delta, day),
    db
      .prepare(
        "UPDATE tenant_neuron_budget SET neurons = max(0, neurons + ?) WHERE tenant_id = ? AND day = ?",
      )
      .bind(delta, tenant, day),
  ];
}

/** What a tenant may still spend today (for a cheap "can we afford it" check before a call). */
export async function remainingNeurons(
  db: D1Database,
  tenant: string,
  day: string,
  limits: BudgetLimits,
): Promise<number> {
  if (limits.killSwitch) return 0;
  const row = await db
    .prepare(
      `SELECT (SELECT neurons FROM neuron_budget WHERE day = ?1) AS total,
              (SELECT neurons FROM tenant_neuron_budget WHERE tenant_id = ?2 AND day = ?1) AS mine`,
    )
    .bind(day, tenant)
    .first<{ total: number | null; mine: number | null }>();
  return Math.min(limits.total - (row?.total ?? 0), limits.perTenant - (row?.mine ?? 0));
}
