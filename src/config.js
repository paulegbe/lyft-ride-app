import rideConfig from "../ride-config.json";

const SITE_ORIGIN = "https://akamapaul.com";

export function loadConfig() {
  if (!Array.isArray(rideConfig.steps) || rideConfig.steps.length === 0) {
    throw new Error("ride-config.json needs at least one tour step");
  }
  return rideConfig;
}

export function siteOrigin(config = loadConfig()) {
  return config.siteOrigin || SITE_ORIGIN;
}
