/**
 * Insert or replace the report section in a pull request body. The section is
 * wrapped in HTML comment markers so a later run replaces it in place and
 * leaves the rest of the body alone.
 */

export const START_MARKER = "<!-- harness-telemetry:start -->";
export const END_MARKER = "<!-- harness-telemetry:end -->";

export function upsertSection(body: string, section: string): string {
  const block = `${START_MARKER}\n${section.trimEnd()}\n${END_MARKER}`;
  const start = body.indexOf(START_MARKER);
  const end = body.indexOf(END_MARKER);
  if (start !== -1 && end > start) {
    return body.slice(0, start) + block + body.slice(end + END_MARKER.length);
  }
  const trimmed = body.trimEnd();
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

export interface GitHubTarget {
  owner: string;
  repo: string;
  pullNumber: number;
  token: string;
  apiUrl?: string;
}

async function gh<T>(target: GitHubTarget, path: string, init: RequestInit = {}): Promise<T> {
  const base = target.apiUrl ?? "https://api.github.com";
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${target.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${init.method ?? "GET"} ${path} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Commit SHAs on a pull request, for commit-based attribution. */
export async function pullRequestCommits(target: GitHubTarget): Promise<string[]> {
  const shas: string[] = [];
  for (let page = 1; ; page++) {
    const batch = await gh<Array<{ sha: string }>>(
      target,
      `/repos/${target.owner}/${target.repo}/pulls/${target.pullNumber}/commits?per_page=100&page=${page}`,
    );
    shas.push(...batch.map((c) => c.sha));
    if (batch.length < 100) return shas;
  }
}

export async function injectIntoPullRequest(target: GitHubTarget, section: string): Promise<void> {
  const path = `/repos/${target.owner}/${target.repo}/pulls/${target.pullNumber}`;
  const pr = await gh<{ body: string | null }>(target, path);
  const body = upsertSection(pr.body ?? "", section);
  await gh(target, path, { method: "PATCH", body: JSON.stringify({ body }) });
}
