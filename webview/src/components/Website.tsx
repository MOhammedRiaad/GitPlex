import type { RepoState, Ref, WebsiteInfo, WebTarget } from '../../../src/shared/types';
import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import { Icon, IconButton } from './Icon';

/** The server that the remotes are on. Asked again after every change, because a remote’s address can change. */
export function useWebsite(repo: RepoState): WebsiteInfo | null {
  const client = useClient();
  return useLoaded(() => client.request('getWebsite', {}), repo).value;
}

/** Opening and copying, which say what’s wrong when there’s no page. */
function usePage() {
  const client = useClient();
  const { report } = useOperations();
  return {
    open: (target: WebTarget) => void client.request('openWebsite', { target }).catch(report),
    copy: (target: WebTarget) => void client.request('copyLink', { target }).catch(report),
  };
}

const openLabel = (name: string | null) => `Open on ${name ?? 'the website'}`;

export function WebsiteButtons({ target, name }: { target: WebTarget; name: string | null }) {
  const page = usePage();
  return (
    <>
      <button type="button" className="secondary" onClick={() => page.open(target)}>
        <Icon name="code:link-external" />
        {openLabel(name)}
      </button>
      <button type="button" className="secondary" onClick={() => page.copy(target)}>
        <Icon name="code:link" />
        Copy link
      </button>
    </>
  );
}

/** For a row in the list of branches. */
export function BranchLinks({ branch: { fullName, name }, server }: { branch: Ref; server: string | null }) {
  const page = usePage();
  const target: WebTarget = { kind: 'branch', ref: fullName };
  return (
    <>
      <IconButton icon="code:link-external" label={`Open ${name} on ${server ?? 'the website'}`} onClick={() => page.open(target)} />
      <IconButton icon="code:clippy" label={`Copy link to ${name}`} onClick={() => page.copy(target)} />
    </>
  );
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
