export interface Lane {
  /** Zero-based column of the block among those it overlaps. */
  lane: number;
  /** How many columns its overlap group needs. */
  lanes: number;
}

interface Span {
  id: string;
  start: number;
  end: number;
}

/** Lays overlapping blocks side by side, like a calendar does. */
export function assignLanes(spans: readonly Span[]): Map<string, Lane> {
  const result = new Map<string, Lane>();
  const sorted = spans.toSorted((a, b) => a.start - b.start || a.end - b.end);

  let group: Span[] = [];
  let groupEnd = -Infinity;
  let laneEnds: number[] = [];

  const closeGroup = () => {
    for (const span of group) {
      const placed = result.get(span.id);
      if (placed) placed.lanes = laneEnds.length;
    }
    group = [];
    laneEnds = [];
  };

  for (const span of sorted) {
    if (span.start >= groupEnd) closeGroup();

    let lane = laneEnds.findIndex((end) => end <= span.start);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = span.end;

    result.set(span.id, { lane, lanes: 1 });
    group.push(span);
    groupEnd = Math.max(groupEnd, span.end);
  }
  closeGroup();

  return result;
}
