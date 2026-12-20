import { key as prefKey, owner, visible } from "../core/account.js";
export function trainingFeatures() {
  return Object.fromEntries(["gym", "bodyweight"].map((id) => [id, localStorage.getItem(prefKey("training." + id)) !== "off"]));
}

export function updateTrainingVisibility() {
  document.body.classList.toggle("training-off", !Object.values(trainingFeatures()).some(Boolean));
}
