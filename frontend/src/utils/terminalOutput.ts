const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

// Replay events can combine a previously received prefix with new output.
// Offsets count UTF-8 bytes, while JavaScript string indexes count UTF-16 units.
export function unseenTerminalOutput(data: string, offset: number, received: number): string {
  if (offset <= received) return "";
  const bytes = encoder.encode(data);
  const overlap = received - (offset - bytes.length);
  return overlap > 0 ? decoder.decode(bytes.subarray(overlap)) : data;
}
