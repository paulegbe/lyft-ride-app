import rideConfig from "../ride-config.json";
import triviaBank from "../data/trivia.json";

const SITE_ORIGIN = "https://akamapaul.com";

export function loadConfig() {
  if (!Array.isArray(rideConfig.steps) || rideConfig.steps.length === 0) {
    throw new Error("ride-config.json needs at least one tour step");
  }
  return rideConfig;
}

export function loadTrivia() {
  if (!Array.isArray(triviaBank.questions) || triviaBank.questions.length === 0) {
    throw new Error("data/trivia.json needs at least one question");
  }
  return triviaBank;
}

export function siteOrigin(config = loadConfig()) {
  return config.siteOrigin || SITE_ORIGIN;
}
