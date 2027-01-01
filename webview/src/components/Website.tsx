import type { RepoState, WebsiteInfo, WebTarget } from '../../../src/shared/types';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Icon } from './Icon';

/** The server that the remotes are on. Asked again after every change, because a remote’s address can change. */
export function useWebsite(repo: RepoState): WebsiteInfo | null {
  const client = useClient();
  return useLoaded(() => client.request('getWebsite', {}), repo).value;
}

/** Opening a page, which says what’s wrong when there’s none. */
function usePage() {
  const client = useClient();
  const { report } = useOperations();
  return { open: (target: WebTarget) => void client.request('openWebsite', { target }).catch(report) };
}

export function StartPullRequest({ branch, request }: { branch: string; request: string }) {
  const page = usePage();
  return (
    <button type="button" className="secondary wide" onClick={() => page.open({ kind: 'pullRequest', ref: `refs/heads/${branch}` })}>
      <Icon name="code:git-pull-request" />
      Start a {request}
    </button>
  );
}
