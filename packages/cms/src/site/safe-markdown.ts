// Markdown for owner content: raw HTML is dropped and links or images may only use web, mail, phone or same-site URLs.
import { Marked, type Token } from "marked";

const SAFE_URL = /^(https?:\/\/|mailto:|tel:|\/|#)/i;

export function safeMarkdown(): Marked {
  return new Marked({
    renderer: { html: () => "" },
    walkTokens(token: Token) {
      if ((token.type === "link" || token.type === "image") && !SAFE_URL.test(token.href.trim()))
        token.href = "#";
    },
  });
}
