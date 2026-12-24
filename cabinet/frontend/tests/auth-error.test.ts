import { describe, expect, it } from "vitest";

import { authErrorText } from "@/features/auth/model/auth-error";
import { loginHref, switchAccountHref } from "@/features/auth/model/login-href";
import de from "@/messages/de/common.json";
import en from "@/messages/en/common.json";
import fr from "@/messages/fr/common.json";
import ru from "@/messages/ru/common.json";
import vi from "@/messages/vi/common.json";

const WORDS = ["denied", "invalid", "exchange", "disabled", "no_access", "unavailable", "bad_return", "session_ended", "not_confirmed", "other_account", "internal", "failed"];

/** The catalogue key a word picks. */
const keyOf = (word: string): string => authErrorText(word, (key) => key);

describe("authErrorText", () => {
  it("should have a text of its own for every word of the contract", () => {
    expect(new Set(WORDS.map(keyOf)).size).toBe(WORDS.length);
  });

  it.each(WORDS)("should say %s in every locale", (word) => {
    const key = keyOf(word);
    expect(en).toHaveProperty([key]);
    for (const catalogue of [ru, de, fr, vi]) expect(catalogue).toHaveProperty([key, "t"], expect.stringMatching(/\S/));
  });

  it.each(["some_new_word", "", "constructor", "<b>x</b>"])("should answer %j with the general text, never with the word", (word) => {
    expect(keyOf(word)).toBe("auth.error.failed");
  });
});

describe("the login's address", () => {
  it("should carry the page, and ask for the account chooser only to switch", () => {
    const page = "/cabinet/en/invest?tab=book";
    expect(loginHref(page)).toBe("/cabinet/api/auth/login?return_to=%2Fcabinet%2Fen%2Finvest%3Ftab%3Dbook");
    expect(new URL(switchAccountHref(page), "https://invest.test").searchParams.get("prompt")).toBe("select_account");
    expect(new URL(switchAccountHref(page), "https://invest.test").searchParams.get("return_to")).toBe(page);
  });
});
