import pkg from "../../../package.json" with { type: "json" };

// App configuration
export const APP_CONFIG = {
  name: "OriginRouter",
  description: "",
  version: pkg.version,
};

// GitHub configuration
//
// One place decides where an installed build looks for itself. The repository slug
// keeps the "-suite" suffix only because GitHub retired the shorter name for this
// organisation and refuses to hand it back; everything the user installs, reads or
// types is OriginRouter, and no product, package or artifact name carries the suffix.
export const GITHUB_CONFIG = {
  repo: "origin-corps/origin-router",
  repoUrl: "https://github.com/origin-corps/origin-router",
  changelogUrl: "https://raw.githubusercontent.com/origin-corps/origin-router/refs/heads/main/CHANGELOG.md",
  releasesUrl: "https://github.com/origin-corps/origin-router/releases/latest",
  releasesApiUrl: "https://api.github.com/repos/origin-corps/origin-router/releases/latest",
};

// Updater configuration
//
// There is no package registry in the install path any more. The product is
// installed from the GitHub release (Windows installer / portable zip) or the
// one-line install script, and updated the same way: the launcher reads the
// release feed, downloads OriginRouter-Setup-<version>.exe, verifies the
// .sha256 next to it and runs the silent Inno update.
export const UPDATER_CONFIG = {
  installCmd: GITHUB_CONFIG.releasesUrl,
  installCmdLatest: GITHUB_CONFIG.releasesUrl,
  // The two one-line installers, shown on the landing page and in the docs. Both
  // are exported because this module is bundled for the browser too, where there
  // is no process.platform to branch on - the caller picks.
  installScriptCmdPosix:
    "curl -fsSL https://raw.githubusercontent.com/origin-corps/origin-router/main/install.sh | bash",
  installScriptCmdWin:
    "irm https://raw.githubusercontent.com/origin-corps/origin-router/main/install.ps1 | iex",
  releasesApiUrl: GITHUB_CONFIG.releasesApiUrl,
  shutdownCountdownSec: 3,
  exitDelayMs: 500,
  statusPort: 20129,
  statusPollIntervalMs: 1000,
  statusLogTailLines: 8,
  installRetries: 3,
  installRetryDelayMs: 5000,
  lingerAfterDoneMs: 30000,
  waitForExitMinMs: 5000,
  waitForExitMaxMs: 20000,
  waitForExitCheckMs: 500,
  appPort: 20128,
};

// Theme configuration
export const THEME_CONFIG = {
  storageKey: "theme",
  defaultTheme: "system", // "light" | "dark" | "system"
};

// Subscription
export const SUBSCRIPTION_CONFIG = {
  price: 1.0,
  currency: "USD",
  interval: "month",
  planName: "Pro Plan",
};

// API endpoints
export const API_ENDPOINTS = {
  users: "/api/users",
  providers: "/api/providers",
  payments: "/api/payments",
  auth: "/api/auth",
};

export const CONSOLE_LOG_CONFIG = {
  maxLines: 200,
  pollIntervalMs: 1000,
};

// Client-side store TTL: how long fetched data stays fresh before re-fetching
export const CLIENT_STORE_TTL_MS = 60000;

// Quota auto-ping: keep 5h windows warm by sending a tiny request right after reset.
export const QUOTA_AUTOPING_CONFIG = {
  tickIntervalMs: 60000,                // scheduler tick
  pingLeadMs: 5000,                     // fire once reset passes (within tolerance)
  refreshAheadMs: 300000,               // refetch usage when within 5min of reset
  failureCooldownMs: 900000,            // avoid failed ping spam while upstream/auth is unhealthy
  providers: {
    claude: {
      settingsKey: "claudeAutoPing",    // preserve existing settings contract
      quotaKey: "session (5h)",         // quota key returned by usage handler
      pingModel: "claude-haiku-4-5-20251001",
      pingText: "hi",
      pingMaxTokens: 1,
    },
    codex: {
      settingsKey: "codexAutoPing",
      quotaKey: "session",
      pingWhenResetAtSlides: true,
      resetAtDriftMs: 30000,
      minPingIntervalMs: 600000,
      skipWhenBlockingQuotaExhausted: true,
      // gpt-5.6-terra is the lightweight model for auto-pinging Codex 5h reset window.
      pingModel: "gpt-5.6-terra",
      pingText: "hi",
      pingInstructions: "Reply with OK.",
      pingReasoningEffort: "none",
    },
  },
};

// Re-export from providers.js for backward compatibility
export {
  FREE_PROVIDERS,
  OAUTH_PROVIDERS,
  APIKEY_PROVIDERS,
  WEB_COOKIE_PROVIDERS,
  AI_PROVIDERS,
  AUTH_METHODS,
} from "./providers.js";

// Re-export from models.js for backward compatibility
export {
  PROVIDER_MODELS,
  AI_MODELS,
} from "./models.js";
