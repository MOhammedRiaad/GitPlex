/** A command that waits, for a shell that Git starts. Some installations of Git have no “sleep”. */
export const wait = (ms: number) => `node -e "setTimeout(() => {}, ${ms})"`;
