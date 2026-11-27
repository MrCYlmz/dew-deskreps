interface AnnouncerProps {
  // A new `id` re-renders the text, so the same message is announced again.
  message: { id: number; text: string } | null;
}

export function Announcer({ message }: AnnouncerProps) {
  return (
    <div class="visually-hidden" role="status">
      {message && <span key={message.id}>{message.text}</span>}
    </div>
  );
}
