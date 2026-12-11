export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export const notFound = (what = "Resource") => new HttpError(404, "not_found", `${what} not found`);
export const unauthorized = () => new HttpError(401, "unauthorized", "Please log in");
export const badRequest = (message: string) => new HttpError(400, "bad_request", message);

/** An ingestion failure whose message is safe and useful to show the user. Not retried. */
export class UserFacingError extends Error {}
