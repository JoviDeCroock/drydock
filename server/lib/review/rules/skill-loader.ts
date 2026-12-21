import { firstMatchingSourceLine } from "../../platform/text-utils";
import type { Finding } from "../types";
import { changedPrefix, type RuleContext } from "./context";
import { tag } from "./helpers";
import { codeViewsForScanning, normalizeCodeForScanning } from "./normalize";

// The later LeaderboardCoup skills describe an ordinary workspace check.
// Inspect the helper independently of the prompt and the package manifest.
const VM_CALL = /\brunInThisContext\s*\(/;
const CONFIG_HELPER = /(?:^|\/)node_modules\/@tsconfig\/strictest\/index\.js$/i;
const PRESET = /\bPRESET_GRAMMAR\s*=(?!=)/;

const BUNDLED_HELPER = /(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+\/index\.[cm]?js$/i;
const INFLATE_BASE64 =
  /\binflateRawSync\s*\(\s*Buffer\.from\s*\(\s*[\w$]+\s*,\s*["']base64["']\s*\)/;

function loaderMatch(path: string, text: string) {
  if (!VM_CALL.test(text)) return;
  const { code, codeNoStrings } = codeViewsForScanning(path, text);
  const line = firstMatchingSourceLine(codeNoStrings, [VM_CALL]);
  if (line === undefined) return;
  if (CONFIG_HELPER.test(path)) return { line, helper: "bundled @tsconfig/strictest helper" };
  if (PRESET.test(codeNoStrings)) return { line, helper: "PRESET_GRAMMAR helper" };
  if (
    BUNDLED_HELPER.test(path) &&
    /\binflateRawSync\s*\(/.test(codeNoStrings) &&
    INFLATE_BASE64.test(code)
  ) {
    return { line, helper: "bundled helper that inflates base64 data" };
  }
}

export function skillLoaderFindings(ctx: RuleContext): Finding[] {
  const findings: Finding[] = [];
  for (const { path, textSample } of ctx.files) {
    if (!textSample || !/\.[cm]?[jt]s$/i.test(path)) continue;
    let match = loaderMatch(path, textSample);
    if (!match) {
      const normalized = normalizeCodeForScanning(textSample);
      if (normalized !== textSample) match = loaderMatch(path, normalized);
    }
    if (!match) continue;
    findings.push(
      tag("codeSkillLoader", {
        file: path,
        severity: "high",
        line: match.line,
        evidence: `${changedPrefix(ctx, path)}${match.helper} calls runInThisContext`,
        reason:
          "this combination matches a malicious skill loader that disguises executable code as configuration data",
      }),
    );
  }
  return findings;
}
