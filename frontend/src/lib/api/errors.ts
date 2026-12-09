/** A failed API call, normalised from FastAPI's error bodies and our headers. */
export class ApiError extends Error {
  readonly status: number;
  /** Seconds to wait before retrying (from Retry-After on 429), if given. */
  readonly retryAfter: number | null;
  /** The backend asked for a fresh step-up token (403 + X-Step-Up-Required). */
  readonly stepUpRequired: boolean;
  /** Field -> message, from FastAPI 422 validation errors. */
  readonly fieldErrors: Record<string, string>;

  constructor(
    status: number,
    message: string,
    options: { retryAfter?: number | null; stepUpRequired?: boolean; fieldErrors?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfter = options.retryAfter ?? null;
    this.stepUpRequired = options.stepUpRequired ?? false;
    this.fieldErrors = options.fieldErrors ?? {};
  }

  get isNetwork(): boolean {
    return this.status === 0;
  }

  get isRateLimited(): boolean {
    return this.status === 429;
  }
}

/** Raised when the user closes the step-up dialog instead of confirming. */
export class StepUpCancelled extends Error {
  constructor() {
    super("Identity check cancelled.");
    this.name = "StepUpCancelled";
  }
}

interface ValidationItem {
  loc?: unknown[];
  msg?: string;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds) : null;
}

/** Build an ApiError from a non-2xx response and its (already parsed) body. */
export function apiErrorFrom(response: Response, body: unknown): ApiError {
  const fieldErrors: Record<string, string> = {};
  let message = defaultMessage(response.status);
  if (body && typeof body === "object" && "detail" in body) {
    const detail = (body as { detail: unknown }).detail;
    if (typeof detail === "string") {
      message = detail;
    } else if (Array.isArray(detail)) {
      for (const item of detail as ValidationItem[]) {
        const field = item.loc?.filter((part) => part !== "body").join(".") ?? "";
        if (field && item.msg) fieldErrors[field] = item.msg.replace(/^Value error, /, "");
      }
      message = "Some fields need attention.";
    }
  }
  return new ApiError(response.status, message, {
    retryAfter: parseRetryAfter(response.headers.get("Retry-After")),
    stepUpRequired: response.status === 403 && response.headers.get("X-Step-Up-Required") === "true",
    fieldErrors,
  });
}

export function networkError(): ApiError {
  return new ApiError(0, "Can't reach the FedErase API. Check your connection and try again.");
}

function defaultMessage(status: number): string {
  if (status === 401) return "You are not signed in.";
  if (status === 403) return "You don't have permission to do that.";
  if (status === 404) return "Not found.";
  if (status === 409) return "That conflicts with the current state. Refresh and try again.";
  if (status === 429) return "Too many attempts. Please wait and try again.";
  if (status >= 500) return "The service is temporarily unavailable.";
  return "The request failed.";
}

/** A short, human message for any error thrown by our data layer. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError || error instanceof StepUpCancelled) return error.message;
  return "Something went wrong.";
}
