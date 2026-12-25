/** A number next to a label. The space keeps “Push 2” from being read as “Push2”. */
export function Count({ value }: { value: number }) {
  return (
    <>
      {' '}
      <span className="count">{value}</span>
    </>
  );
}
