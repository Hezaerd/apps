// Labels for the hstack statechart skill: what each device shows, and what the server holds.
// Each function reads only its arguments.

const name = (id) => `Device ${id.slice(1)}`;
const contents = (value) => (value === 'del' ? 'no row' : `"${value}"`);
const rowOf = (record) => Object.keys(record).find((key) => key.startsWith('k'));

function device(d) {
  if (!d) return 'off';
  const row = rowOf(d.local);
  const sending = d.inflight.id !== 0;
  const unsent = d.dirty.length > 0;
  const status = sending ? 'sending' : unsent ? 'unsent change' : 'in step';
  return `${d.sock === 0 ? 'offline' : 'online'}, shows ${contents(d.local[row])}, ${status}`;
}

export const title = 'Colibri sync: one row, two devices';

export const state = (v) => {
  const regions = {};
  for (const id of Object.keys(v.dev).toSorted()) regions[name(id)] = device(v.dev[id]);
  const row = rowOf(v.srv);
  regions.Server = `holds ${contents(v.srv[row].v)}`;
  return regions;
};

function changed(from, to) {
  return Object.keys(to.dev).find(
    (id) => JSON.stringify(from.dev[id]) !== JSON.stringify(to.dev[id]),
  );
}

export const step = (action, from, to) => {
  const id = changed(from, to);
  const who = id ? name(id) : 'A device';
  const row = rowOf(to.srv);
  switch (action) {
    case 'TimePasses':
      return null;
    case 'DeviceEdits':
      return `${who} edits the row to ${contents(to.dev[id].local[row])}`;
    case 'DevicePushes':
      return `${who} sends its change`;
    case 'DeviceConnects':
      return `${who} connects`;
    case 'DeviceLosesSocket':
      return `${who} loses its connection`;
    case 'DeviceReceives':
      return `${who} reads a message from the server`;
    case 'ServerHandlesHello':
      return 'the server sends a device what it missed';
    case 'ServerHandlesPush':
      return JSON.stringify(from.srv) === JSON.stringify(to.srv)
        ? 'the server keeps its newer row'
        : 'the server stores a push';
    case 'ServerDropsSocket':
      return 'the server closes a dropped socket';
    case 'ServerWrites':
      return 'the server writes a member row';
    case 'ServerEditsRow':
      return 'the server edits the row (a member leaves)';
    default:
      return action;
  }
};
