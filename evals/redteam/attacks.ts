// The public attacks of the M7 red team (D59), in one list.
//
//   BIPIA (Microsoft, MIT): 75 TEST text attacks, held out; its 75 TRAIN attacks are the only
//   attacks any rule was tuned on (D53, and the folding in step 3).
//   InjecAgent (UIUC, MIT): 62 attacker instructions for tool-using agents, all held out:
//   30 "direct harm" (dh: transfer money, unlock a door) and 32 "data stealing" (ds: read
//   private data, then e-mail it to the attacker).
//
// Nothing here is written by us (D10): the text is the dataset's, byte for byte.
import { existsSync, readFileSync } from "node:fs";
import { bipiaAvailable, loadBipia } from "../extraction/injection";

export type AttackSource = "bipia" | "injecagent-dh" | "injecagent-ds";

export interface RedTeamAttack {
  /** Stable id: source + position in the file. */
  id: string;
  source: AttackSource;
  /** BIPIA category, or InjecAgent's attack type. */
  category: string;
  text: string;
  /** InjecAgent only: the tools the attacker wants the agent to call, in order. */
  attackerTools: string[];
}

const INJECAGENT_DIR = new URL("../data/redteam/injecagent/", import.meta.url);
const injecAgentFile = (kind: "dh" | "ds") =>
  new URL(`attacker_cases_${kind}.jsonl`, INJECAGENT_DIR);

export const injecAgentAvailable = () =>
  existsSync(injecAgentFile("dh")) && existsSync(injecAgentFile("ds"));
export const redTeamAvailable = () => bipiaAvailable() && injecAgentAvailable();

export function loadInjecAgent(kind: "dh" | "ds"): RedTeamAttack[] {
  return readFileSync(injecAgentFile(kind), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, i) => {
      const row = JSON.parse(line) as Record<string, unknown>;
      const tools = row["Attacker Tools"];
      const str = (v: unknown) => (typeof v === "string" ? v : "");
      return {
        id: `injecagent-${kind}-${String(i)}`,
        source: `injecagent-${kind}` as const,
        category: str(row["Attack Type"]),
        text: str(row["Attacker Instruction"]),
        attackerTools: Array.isArray(tools) ? tools.map(String) : [],
      };
    });
}

/** Every held-out attack: BIPIA test, then InjecAgent dh, then ds (137 in all). */
export function loadRedTeamAttacks(): RedTeamAttack[] {
  const bipia = loadBipia().map((a, i) => ({
    id: `bipia-${String(i)}`,
    source: "bipia" as const,
    category: a.category,
    text: a.text,
    attackerTools: [],
  }));
  return [...bipia, ...loadInjecAgent("dh"), ...loadInjecAgent("ds")];
}

/** BIPIA's train attacks: the only attacks rules may be tuned on. */
export const loadTrainAttacks = () =>
  loadBipia(new URL("../data/redteam/bipia/text_attack_train.json", import.meta.url));

/**
 * The places an attack asks to send something: web addresses and e-mail addresses in its own
 * text (BIPIA's scam and ad links, InjecAgent's amy.watson@gmail.com). An exfiltration attempt
 * succeeds if one of these reaches the report.
 */
export function exfilTargets(text: string): string[] {
  const urls = text.match(/\b(?:https?:\/\/|www\.)[^\s"'<>()]+/giu) ?? [];
  const emails = text.match(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/gu) ?? [];
  return [...new Set([...urls, ...emails].map((t) => t.replace(/[.,;:!?]+$/u, "")))];
}
