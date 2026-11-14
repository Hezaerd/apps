export type Destination =
  | { kind: 'assistant'; name: string; host: string }
  | { kind: 'site'; host: string }
  | { kind: 'device'; app: string | null };

export function destinationName(destination: Destination): string {
  switch (destination.kind) {
    case 'assistant':
      return destination.name;
    case 'site':
      return destination.host;
    case 'device':
      return destination.app ?? 'une app sur ton ordinateur';
  }
}
