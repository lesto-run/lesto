import { LestoError } from "@lesto/errors";

export type RefusalCode =
  | "NOT_SET_UP"
  | "ALREADY_SET_UP"
  | "PLAN_PENDING"
  | "PLAN_NOT_FOUND"
  | "PLAN_NOT_PUBLISHABLE"
  | "LIVE_DRIFTED"
  | "PATH_NOT_EDITABLE"
  | "FILE_TOO_LARGE"
  | "BAD_CONTENT"
  | "NO_CHANGES"
  | "UPLOAD_FAILED"
  | "PUBLISH_NOT_CONFIRMED"
  | "NO_PREVIOUS_VERSION"
  | "CHALLENGE_UNKNOWN"
  | "CHALLENGE_EXPIRED"
  | "CHALLENGE_MISMATCH"
  | "CREDENTIAL_NOT_PINNED"
  | "ASSERTION_INVALID"
  | "USER_VERIFICATION_REQUIRED"
  | "PINNED_ASSERTION_REQUIRED"
  | "SETUP_TOKEN_INVALID"
  | "ALREADY_PINNED"
  | "REGISTRATION_INVALID"
  | "RESET_NOT_ALLOWED"
  | "CONSENT_UNKNOWN"
  | "BUSY"
  | "FREEZE_TOKEN_INVALID"
  | "RECOVERY_CODE_INVALID"
  | "RATE_LIMITED"
  | "BAD_REQUEST";

export class Refusal extends LestoError<RefusalCode> {
  constructor(code: RefusalCode, message: string, details: Record<string, unknown> = {}) {
    super(code, message, details);
    this.name = "Refusal";
  }

  toJSON(): Record<string, unknown> {
    return { refused: this.code, message: this.message, ...this.details };
  }
}
