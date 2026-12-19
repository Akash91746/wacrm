export type SignupConfig = {
  state: string;
  app_id: string;
  config_id: string;
  api_version: string;
  coexistence_enabled?: boolean;
};
export type SignupMode = "cloud_api" | "coexistence";
export type SignupAssets = {
  waba_id: string;
  phone_number_id?: string;
  signup_event?: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";
};
type Facebook = {
  init(options: Record<string, unknown>): void;
  login(
    callback: (response: { authResponse?: { code?: string } }) => void,
    options: Record<string, unknown>,
  ): void;
};
declare global {
  interface Window {
    FB?: Facebook;
  }
}

export function parseSignupEvent(
  origin: string,
  raw: unknown,
): { event: string; data?: SignupAssets } | null {
  if (
    !["https://www.facebook.com", "https://web.facebook.com"].includes(origin)
  )
    return null;
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!value || value.type !== "WA_EMBEDDED_SIGNUP") return null;
    if (["CANCEL", "ERROR"].includes(value.event))
      return { event: value.event };
    if (
      !["FINISH", "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"].includes(
        value.event,
      ) ||
      typeof value.data?.waba_id !== "string" ||
      !/^\d{1,40}$/.test(value.data?.waba_id) ||
      (value.data?.phone_number_id !== undefined
        ? typeof value.data.phone_number_id !== "string" ||
          !/^\d{1,40}$/.test(value.data.phone_number_id)
        : value.event === "FINISH")
    )
      return null;
    return {
      event: value.event,
      data: {
        waba_id: value.data.waba_id,
        ...(value.data.phone_number_id
          ? { phone_number_id: value.data.phone_number_id }
          : {}),
        ...(value.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"
          ? { signup_event: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" as const }
          : {}),
      },
    };
  } catch {
    return null;
  }
}

export function loadFacebook(config: SignupConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    const initialize = () => {
      if (!window.FB) {
        reject(
          new Error(
            "Facebook did not load. Check your connection or content blocker and retry.",
          ),
        );
        return;
      }
      try {
        window.FB.init({
          appId: config.app_id,
          version: config.api_version,
          xfbml: false,
          autoLogAppEvents: false,
        });
        resolve();
      } catch {
        reject(
          new Error(
            "Facebook could not initialize. Close this dialog and retry.",
          ),
        );
      }
    };
    if (window.FB) {
      initialize();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://connect.facebook.net/en_US/sdk.js";
    script.async = true;
    const timer = window.setTimeout(() => {
      script.remove();
      reject(
        new Error(
          "Facebook took too long to load. Close this dialog and retry.",
        ),
      );
    }, 15000);
    script.onload = () => {
      clearTimeout(timer);
      initialize();
    };
    script.onerror = () => {
      clearTimeout(timer);
      script.remove();
      reject(
        new Error(
          "Facebook could not load. Check your connection or content blocker and retry.",
        ),
      );
    };
    document.head.appendChild(script);
  });
}

// Call directly inside a click handler so browsers retain popup permission.
export function launchSignup(
  config: SignupConfig,
  complete: (code: string, assets: SignupAssets) => void,
  fail: (message: string) => void,
  mode: SignupMode = "cloud_api",
): () => void {
  let code = "";
  let assets: SignupAssets | undefined;
  let finished = false;
  const clean = () => {
    finished = true;
    window.removeEventListener("message", receive);
    clearTimeout(timer);
  };
  const error = (message: string) => {
    if (finished) return;
    clean();
    fail(message);
  };
  const finish = () => {
    if (!finished && code && assets) {
      clean();
      complete(code, assets);
    }
  };
  const receive = (event: MessageEvent) => {
    const result = parseSignupEvent(event.origin, event.data);
    if (!result || finished) return;
    if (result.event === "CANCEL") {
      error("Facebook setup was cancelled. You can try again.");
      return;
    }
    if (result.event === "ERROR") {
      error(
        "Facebook could not finish setup. Check your business permissions and retry.",
      );
      return;
    }
    assets = result.data;
    finish();
  };
  const timer = window.setTimeout(
    () =>
      error(
        "Facebook setup timed out or the popup was closed. Allow popups, then try again.",
      ),
    600000,
  );
  window.addEventListener("message", receive);
  try {
    if (!window.FB) throw new Error("Facebook is unavailable.");
    window.FB.login(
      (response) => {
        if (finished) return;
        if (!response.authResponse?.code) {
          error(
            "Facebook setup was cancelled or blocked. Allow popups, then try again.",
          );
          return;
        }
        code = response.authResponse.code;
        finish();
      },
      {
        config_id: config.config_id,
        response_type: "code",
        override_default_response_type: true,
        auth_type: "rerequest",
        extras: {
          setup: {},
          ...(mode === "coexistence"
            ? { featureType: "whatsapp_business_app_onboarding" }
            : {}),
        },
      },
    );
  } catch {
    error("Facebook could not open. Allow popups and try again.");
  }
  return clean;
}
