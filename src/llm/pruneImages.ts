import type { Message } from './types';

/**
 * Remove base64 image data from all but the most recent `keepLast` screenshots
 * in the conversation history. Older image parts are replaced with a text note.
 *
 * This keeps context window usage flat regardless of conversation length.
 */
export function pruneImages(messages: Message[], keepLast = 1): Message[] {
  // Collect indices of user messages that contain at least one image part
  const imageMessageIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (
      msg.role === 'user' &&
      Array.isArray(msg.content) &&
      msg.content.some((p) => p.type === 'image')
    ) {
      imageMessageIndices.push(i);
    }
  }

  // Determine which indices should be pruned (all except the last `keepLast`)
  const pruneSet = new Set(imageMessageIndices.slice(0, -keepLast));
  if (pruneSet.size === 0) return messages;

  return messages.map((msg, i) => {
    if (!pruneSet.has(i)) return msg;
    if (msg.role !== 'user' || !Array.isArray(msg.content)) return msg;

    // Replace image parts with a short text note; keep text parts intact
    const pruned = msg.content.map((part) =>
      part.type === 'image'
        ? { type: 'text' as const, text: '[screenshot removed — see current step]' }
        : part,
    );
    return { ...msg, content: pruned };
  });
}
