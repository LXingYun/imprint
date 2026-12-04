#!/usr/bin/env node
/**
 * Public-repository privacy & secret leak gate.
 * Scans all git-tracked files (and untracked non-ignored files) to guarantee
 * zero personal domains, private IPs, secrets, or private bookmarks ever enter git.
 */
import { execSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const FORBIDDEN_PATTERNS = [
  { label: 'Personal domain', re: /shantotto\.(cn|top)/i },
  { label: 'Personal LAN IP', re: /\b10\.10\.10\.\d+\b/ },
  { label: 'Personal Tailscale IP', re: /\b100\.(68|77|83|86)\.\d+\.\d+\b/ },
  { label: 'Personal cloud IP', re: /\b(123\.207\.186\.82|192\.220\.31\.166|111\.228\.5\.212)\b/ },
  { label: 'Personal host/agent alias', re: /知微|Shantotto-Nas|idrac-CXSDJK2|CXSDJK2/i },
  { label: 'Personal bookmark leak', re: /south-plus|javbus|switch618|gamer520/i },
  { label: 'Private key block', re: /-----BEGIN (OPENSSH|RSA|EC|PRIVATE) KEY-----/ },
  { label: 'Hardcoded OpenAI/API sk- token', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { label: 'Personal coordinates', re: /32\.94.*115\.84|115\.84.*32\.94/ }
];

const files = execSync('git ls-files --cached --others --exclude-standard', { encoding: 'utf8' })
  .split('\n')
  .map(s => s.trim())
  .filter(Boolean)
  .filter(f => f !== 'scripts/check-privacy.mjs');

const findings = [];
for (const file of files) {
  let st;
  try { st = statSync(file); } catch { continue; }
  if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
  const content = readFileSync(file, 'utf8');
  const lines = content.split('\n');
  lines.forEach((line, idx) => {
    for (const { label, re } of FORBIDDEN_PATTERNS) {
      if (re.test(line)) {
        findings.push(`${file}:${idx + 1} [${label}]`);
      }
    }
  });
}

if (findings.length > 0) {
  console.error('PRIVACY AUDIT FAILED — forbidden personal data detected:');
  for (const f of findings) console.error('  -', f);
  process.exit(1);
}

console.log(`Privacy audit passed across ${files.length} repo files (0 leaks).`);
