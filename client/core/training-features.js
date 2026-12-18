export function trainingFeatures() {
  return Object.fromEntries(["gym", "bodyweight"].map((id) => [id, localStorage.getItem("training." + id) !== "off"]));
}

export function updateTrainingVisibility() {
  document.body.classList.toggle("training-off", !Object.values(trainingFeatures()).some(Boolean));
}
