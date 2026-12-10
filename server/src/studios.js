// Each studio's own rules, in one place. Adding a studio, or changing how long its
// commitments last, is an edit here, not a new special case in the logic.
//
// commitmentMonths:   how many months a commitment is valid, counting its opening month.
// showLastCommitment: show the opening month of the patient's last commitment on the arrivals sheet.
export const STUDIOS = [
  { id: 'inshape', name: 'אינשייפ', commitmentMonths: 3, showLastCommitment: false },
  { id: 'mix', name: 'סטודיו מיקס', commitmentMonths: 2, showLastCommitment: true },
  { id: 'beitar', name: 'ביתר 2', commitmentMonths: 2, showLastCommitment: true },
];

export const DEFAULT_COMMITMENT_MONTHS = 3;

export function studioRules(id) {
  return STUDIOS.find((studio) => studio.id === id);
}
