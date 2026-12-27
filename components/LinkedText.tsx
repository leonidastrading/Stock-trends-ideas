/** Text with every "card #N" turned into a link to that card, and every "/chat?thread=N" into a link to that chat answer. */
export default function LinkedText({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  const parts = text.split(/(card #\d+|\/chat\?thread=\d+)/g);
  return (
    <>
      {parts.map((p, i) => {
        const id = /^card #(\d+)$/.exec(p)?.[1];
        if (id) return <a key={i} href={`/cards/${id}`}>{p}</a>;
        if (/^\/chat\?thread=\d+$/.test(p)) return <a key={i} href={p}>the answer in Chat</a>;
        return <span key={i}>{p}</span>;
      })}
    </>
  );
}
