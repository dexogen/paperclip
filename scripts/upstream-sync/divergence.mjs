import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertSha, git } from './git.mjs';

export function writeDivergenceReport(cwd, directory, forkSha, { accepted, candidate }, runGit = git) {
  assertSha(forkSha, 'fork base');
  const old = assertSha(accepted.upstreamSha, 'accepted upstream source');
  const next = assertSha(candidate.upstreamSha, 'candidate upstream source');
  const data = { forkSha, accepted, candidate };

  try {
    const bases = runGit(cwd, ['merge-base', '--all', old, next], { allowFailure: true });
    if (bases.status === 1 && !bases.stdout) {
      data.upstreamMergeBases = [];
      data.previewError = 'Upstream source commits have no common ancestor.';
    } else {
      if (bases.status !== 0) throw new Error('Cannot determine upstream merge bases.');
      data.upstreamMergeBases = bases.stdout.split('\n').map((sha) => assertSha(sha, 'upstream merge base'));
      const counts = runGit(cwd, ['rev-list', '--left-right', '--count', `${old}...${next}`]).stdout;
      if (!/^\d+\s+\d+$/.test(counts)) throw new Error('Cannot count upstream divergence.');
      [data.acceptedOnly, data.candidateOnly] = counts.split(/\s+/).map(Number);
      data.acceptedOnlyCommits = runGit(cwd, ['rev-list', '--max-count=100', `${next}..${old}`])
        .stdout.split('\n').filter(Boolean).map((sha) => assertSha(sha, 'accepted-only commit'));

      // The dry merge writes only Git objects, never the worktree, index, or a ref.
      // Disable rerere and custom hooks; do not check out or execute candidate code.
      const preview = runGit(cwd, ['-c', 'rerere.enabled=false', 'merge-tree', '--write-tree',
        '--name-only', '-z', forkSha, next], { allowFailure: true });
      const fields = preview.stdout.split('\0');
      if (![0, 1].includes(preview.status) || !/^[a-f0-9]{40}$/.test(fields[0])) {
        throw new Error('Git could not preview the merge against the maintained branch.');
      }
      const end = fields.indexOf('', 1);
      if (end < 0 || (preview.status === 1 && end === 1) || (preview.status === 0 && end !== 1)) {
        throw new Error('Unexpected Git merge preview output.');
      }
      data.conflicts = fields.slice(1, end);
    }
  } catch (error) {
    data.previewError = error.message;
  }

  writeFileSync(join(directory, 'upstream-divergence.json'), `${JSON.stringify(data, null, 2)}\n`);
  const count = data.conflicts?.length;
  const evidence = count === undefined ? 'A conflict list could not be computed; see the report.'
    : `The merge preview against the maintained branch found **${count}** conflicting paths.`;
  return [
    '### A new upstream source requires a reviewed merge',
    `- Maintained branch: \`${forkSha}\``,
    `- Accepted upstream: \`${old}\``,
    `- Candidate upstream: \`${next}\``,
    evidence,
    'Download `upstream-divergence.json` for the pinned commits and affected paths. No candidate branch or accepted source was changed.',
  ].join('\n');
}
