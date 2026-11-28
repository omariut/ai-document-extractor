import { extractText, getDocumentProxy } from "unpdf";
import { ExtractionError } from "./errors.js";

/** Extracts the PDF's text layer, all pages merged into one string. */
export async function parsePdf(bytes: Uint8Array): Promise<string> {
  try {
    // unpdf may transfer the buffer to its worker, so hand it a copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  } catch (error) {
    throw new ExtractionError("parse_error", `Could not read the PDF: ${String(error)}`, undefined, {
      cause: error,
    });
  }
}
