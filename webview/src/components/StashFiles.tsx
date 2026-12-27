import { useClient } from '../lib/host';
import { useOperations } from '../lib/operations';
import { useLoaded } from '../lib/useLoaded';
import type { StashedFile } from '../../../src/shared/types';
import { FileList } from './FileList';

/** What’s in a stash, to look at or to get single files from. */
export function StashFiles({ stash, name }: { stash: string; name: string }) {
  const client = useClient();
  const { start, busy, report } = useOperations();
  const { value: files, error } = useLoaded(() => client.request('getStashedFiles', { stash }), stash);
  if (error) return <p role="alert" className="hint stash-files">{error}</p>;
  if (!files) return <p role="status" className="hint stash-files">Loading…</p>;
  return (
    <div className="stash-files">
      <FileList
        label={`Files in ${name}`}
        files={files}
        disabled={busy}
        actions={[
          {
            icon: 'code:insert',
            verb: 'Get only',
            run: (file) => void start({ type: 'takeStashed', stash, paths: [file.path] }),
            applies: (file) => file.kind !== 'deleted',
          },
        ]}
        onOpen={(file) =>
          void client
            .request('openDiff', {
              path: file.path,
              commit: (file as StashedFile).commit,
              ...(file.origPath ? { origPath: file.origPath } : {}),
            })
            .catch(report)
        }
      />
    </div>
  );
}
