import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { h, type VNode } from "preact";
import prerender from "preact-iso/prerender";
import { ReleaseTargetForm } from "../src/pages/Dashboard/Settings/ReleaseTargetForm";
import { ReleaseTargetsModel } from "../src/models/release-targets";
import type { PublicGithubAppInstallation } from "../src/models/github-app";
import { SettingsNav } from "../src/pages/Dashboard/Settings/SettingsNav";
import {
  OPERATOR_SETUP_DOCS,
  SETTINGS_SECTION,
  scrollToSettingsSection,
  settingsTabHref,
} from "../src/pages/Dashboard/Settings/settings-links";

describe("settings tab addresses", () => {
  test("general is the bare settings path and other tabs name themselves", () => {
    expect(settingsTabHref("general")).toBe("/dashboard/settings");
    expect(settingsTabHref("audit")).toBe("/dashboard/settings?tab=audit");
  });

  test("points at an integrations section by its stable id", () => {
    expect(settingsTabHref("integrations", SETTINGS_SECTION.githubApp)).toBe(
      "/dashboard/settings?tab=integrations#github-app",
    );
    expect(settingsTabHref("integrations", SETTINGS_SECTION.npmAccess)).toBe(
      "/dashboard/settings?tab=integrations#npm-access",
    );
  });

  test("renders every tab as a link that can be opened or copied", async () => {
    const { html } = await prerender(h(SettingsNav, { active: "integrations" }) as VNode);

    expect(html).not.toContain("<button");
    expect(html).toContain('href="/dashboard/settings"');
    expect(html).toContain('href="/dashboard/settings?tab=members"');
    expect(html).toMatch(/href="\/dashboard\/settings\?tab=integrations"[^>]*aria-current="page"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("settings section scroll", () => {
  test("scrolls the section the hash names", () => {
    const scrollIntoView = vi.fn();
    const getElementById = vi.fn((id: string) => (id === "github-app" ? { scrollIntoView } : null));

    expect(scrollToSettingsSection("#github-app", { getElementById })).toBe(true);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  test("ignores empty, malformed, and absent targets", () => {
    const getElementById = vi.fn(() => null);

    expect(scrollToSettingsSection("", { getElementById })).toBe(false);
    expect(scrollToSettingsSection("#", { getElementById })).toBe(false);
    expect(scrollToSettingsSection("#%E0%A4%A", { getElementById })).toBe(false);
    expect(scrollToSettingsSection("#npm-access", { getElementById })).toBe(false);
  });
});

describe("integration setup links", () => {
  test("operator links use existing self-hosting headings", () => {
    const guide = readFileSync(new URL("../docs/self-hosting.md", import.meta.url), "utf8");
    const headings = [...guide.matchAll(/^### (.+)$/gm)].map(
      ([, title]) => "#" + title.trim().toLowerCase().replaceAll(" ", "-"),
    );
    for (const link of Object.values(OPERATOR_SETUP_DOCS)) {
      expect(headings).toContain(new URL(link).hash);
    }
  });

  test("the manual target's empty picker links to the selected installation", async () => {
    const targets = new ReleaseTargetsModel();
    targets.formInstallationRowId.value = "selected";
    const activeInstallations = [
      { id: "first", installationId: "1", accountLogin: "person", accountType: "User" },
      { id: "selected", installationId: "2", accountLogin: "team", accountType: "Organization" },
    ] as PublicGithubAppInstallation[];
    const { html } = await prerender(
      h(ReleaseTargetForm, { targets, activeInstallations }) as VNode,
    );
    expect(html).toContain('href="https://github.com/organizations/team/settings/installations/2"');
  });
});
