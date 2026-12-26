import { describe, expect, it } from "vitest";
import * as z from "zod/mini";

import { notificationSettingsSchema } from "@/shared/contracts/notifications";

const topic = { topic: "invest:fee-terms", label: "Fee terms", description: "", subscribed: true, email_enabled: true, required: true, required_reason: "the notice period" };
const channel = { channel: "email", label: "Email", description: "", enabled: true, account_enabled: false };
const account = { in_app_enabled: true, email_enabled: false, email: "c@example.com", email_verified: true };
const settings = { topics: [topic], channels: [channel], account };

const fits = (body: unknown) => z.safeParse(notificationSettingsSchema, body).success;

describe("the schema of the notification settings", () => {
  it("should take what the BFF sends", () => {
    expect(z.parse(notificationSettingsSchema, settings)).toEqual(settings);
  });

  it("should keep null channels as null, which hides them, and not as an empty list", () => {
    expect(z.parse(notificationSettingsSchema, { ...settings, channels: null }).channels).toBeNull();
  });

  it("should take a channel that this build does not know", () => {
    expect(fits({ ...settings, channels: [{ ...channel, channel: "telegram" }] })).toBe(true);
  });

  it.each([
    ["without topics", { topics: undefined }],
    ["without channels, which null would say", { channels: undefined }],
    ["without the account", { account: undefined }],
    ["with a topic that lacks its lock", { topics: [{ ...topic, required: undefined }] }],
    ["with a switch as text", { topics: [{ ...topic, subscribed: "true" }] }],
    ["with a reason that is missing and not null", { topics: [{ ...topic, required_reason: undefined }] }],
    ["with a channel that lacks the account switch", { channels: [{ ...channel, account_enabled: undefined }] }],
  ])("should refuse settings %s", (_, change) => {
    expect(fits({ ...settings, ...change })).toBe(false);
  });
});
