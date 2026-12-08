/** Personas from docs/personas.md, offered as a preference next to work style. */
export type PersonaId = "solo" | "product" | "lead" | "engineer" | "stakeholder" | "agent";

export interface Persona {
  id: PersonaId;
  name: string;
  blurb: string;
  /** Starter work-style text the person can accept and edit. */
  starter: string;
}

export const PERSONAS: Persona[] = [
  {
    id: "solo",
    name: "Solo builder",
    blurb: "Runs the whole project; capture fast, little ceremony.",
    starter: "I build and ship everything myself. Keep tickets short, skip estimates unless asked, and give me one next thing at a time.",
  },
  {
    id: "product",
    name: "Product owner",
    blurb: "Owns the why and the order; shapes epics into stories.",
    starter: "I write stories with acceptance criteria and keep the backlog ranked. Send me scope questions; don't assign me implementation tasks.",
  },
  {
    id: "lead",
    name: "Engineering lead",
    blurb: "Plans sprints, balances load, unblocks people.",
    starter: "I plan sprints and unblock people. Assign me reviews and cross-team blockers, not feature work. Flag anyone over capacity.",
  },
  {
    id: "engineer",
    name: "Engineer or QA",
    blurb: "Picks up work, moves cards, files bugs against stories.",
    starter: "I prefer a few focused tasks over many small ones. Give me backend work; mornings are for deep work.",
  },
  {
    id: "stakeholder",
    name: "Stakeholder",
    blurb: "Reads only; wants risks and progress in plain words.",
    starter: "I only read. Don't assign me work; tell me what's at risk and when it will land.",
  },
  {
    id: "agent",
    name: "AI agent",
    blurb: "Files and updates work through the API for a person.",
    starter: "I file work from Slack and code reviews. Put tickets under the right story; leave assignment to a person.",
  },
];

export const personaName = (id: PersonaId | null | undefined) => PERSONAS.find((p) => p.id === id)?.name ?? "";
