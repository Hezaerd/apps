-------------------------------- MODULE Sync --------------------------------
(***************************************************************************)
(* The sync protocol of @hezaerd/sync: devices and their Durable Object.  *)
(* Server writes are modeled on Colibri's household (`Home`) and on      *)
(* Cozycal's assistant writes (`Notebook.callTool`).                       *)
(*                                                                         *)
(* Each comment `code:` names the code a step or a value stands for. One   *)
(* TLA+ step is one indivisible piece of the code:                         *)
(*  - the server handles one WebSocket message, or one server write, in   *)
(*    one synchronous call with no await (packages/sync/src/server.ts);   *)
(*  - a device handles one message, one local edit, one push, or one      *)
(*    socket event in one synchronous call (packages/sync/src/engine.ts).  *)
(*    TanStack DB delivers the change event of a write synchronously,      *)
(*    inside insert/update/delete, so `applyRemote` and the                *)
(*    `onLocalChanges` call it causes are one step.                        *)
(*                                                                         *)
(* A row's content stands for its hash: two rows with the same content    *)
(* have the same hash (`hashRow` in packages/sync/src/rows.ts).            *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
  Devices,      \* member devices, each with its own engine run
  DeviceKeys,   \* rows that devices write (chores, overrides, completions)
  ServerKeys,   \* rows only the server writes (members, nudges): `receiveOnly`
  Vals,         \* row contents a write can set
  Del,          \* DELETED: the row does not exist
  Lead,         \* MAX_CLOCK_LEAD_MS in server.ts
  Ahead,        \* the device whose clock runs ahead, or a value not in Devices
  AheadBy,      \* how far that clock runs ahead
  MaxTime,      \* bound: last value of the shared real-time clock
  MaxEdits,     \* bound: local edits, all devices together
  MaxConnects,  \* bound: sockets opened, all devices together
  MaxServerWrites, \* bound: server writes (Colibri: upsertMember, nudge)
  MaxServerEdits, \* bound: server edits of rows devices write (Colibri: removeMember,
                  \* Cozycal: callTool)
  AnyServerEdit, \* TRUE: a server edit may also create, delete or rewrite a row (Cozycal)
  FreshEdits,   \* TRUE: every edit writes contents no edit of that row wrote before
  StartOnline   \* TRUE: every device starts connected and caught up

AllKeys == DeviceKeys \cup ServerKeys
Contents == Vals \cup {Del}
None == 0  \* no socket, no inflight push

VARIABLES
  now,      \* real time, as the server's Date.now()
  dev,      \* [Devices -> device engine state]
  srv,      \* [AllKeys -> the server's `rows` table entry]
  seq,      \* max(rows.s)
  socks,    \* <<server-side socket state>>, indexed by socket id
  gone,     \* sockets whose client end has closed
  c2s,      \* <<messages device -> server>> per socket, FIFO
  s2c,      \* <<messages server -> device>> per socket, FIFO
  hist      \* history and bounds, read by no code step:
            \*   edits, swrites, sedits: local edits, server writes and
            \*   server edits of device rows so far
            \*   newestT[k]: time of the newest edit of row k, or -1
            \*   newestV[k]: contents of the edits of row k made at newestT[k]
            \*   written[k]: contents that edits of row k have written

vars == <<now, dev, srv, seq, socks, gone, c2s, s2c, hist>>

Max(a, b) == IF a > b THEN a ELSE b
Min(a, b) == IF a < b THEN a ELSE b

\* A fixed order of the keys, for the loops in the code.
KeyOrder == CHOOSE s \in [1..Cardinality(AllKeys) -> AllKeys] :
              \A i, j \in 1..Cardinality(AllKeys) : i # j => s[i] # s[j]

DevOrder == CHOOSE s \in [1..Cardinality(Devices) -> Devices] :
              \A i, j \in 1..Cardinality(Devices) : i # j => s[i] # s[j]
FirstSock(d) == CHOOSE i \in 1..Cardinality(Devices) : DevOrder[i] = d
Online == 1..Cardinality(Devices)

\* code: the device clock, Date.now() on that device.
Skew(d) == IF d = Ahead THEN AheadBy ELSE 0

-----------------------------------------------------------------------------
(* Device side: packages/sync/src/rows.ts and engine.ts                    *)

\* code: RowMeta. `has` is FALSE where `meta.get(key)` is undefined; hash
\* NoHash is `hash: null`, a row the server never had from this device.
\* `at` is `serverAt`, the time of the version the server holds.
NoHash == "nohash"
NoMeta == [has |-> FALSE, hash |-> NoHash, upd |-> 0, at |-> 0]
Meta(h, u, a) == [has |-> TRUE, hash |-> h, upd |-> u, at |-> a]
\* The server's version, as the device now holds it.
MetaOf(h, u) == Meta(h, u, u)
Upd(m) == IF m.has THEN m.upd ELSE 0  \* code: meta.get(key)?.updatedAt ?? 0

\* code: isDirty in rows.ts
IsDirty(m, h) == IF m.has THEN m.hash # h \/ m.upd > m.at ELSE h # Del

\* code: mergeRemote in rows.ts
Merge(m, lh, rh, ru) ==
  IF IsDirty(m, lh) /\ Upd(m) > ru THEN "keep-local"
  ELSE IF lh = rh THEN "same"
  ELSE "take-remote"

NoFlight == [id |-> None, sent |-> [k \in {} |-> Del]]

InitDev == [local    |-> [k \in AllKeys |-> Del],
            meta     |-> [k \in AllKeys |-> NoMeta],
            dirty    |-> {},
            cursor   |-> 0,
            inflight |-> NoFlight,
            nextId   |-> 1,
            sock     |-> None,
            clock    |-> 0]

\* code: applyRemote, one row, with the onLocalChanges echo of its write.
ApplyOne(D, k, rv, ru) ==
  LET decision == Merge(D.meta[k], D.local[k], rv, ru) IN
  IF decision = "keep-local" THEN D
  ELSE [D EXCEPT !.meta[k] = MetaOf(rv, ru),
                 !.dirty = @ \ {k},
                 !.local[k] = rv]

RECURSIVE ApplyFrom(_, _, _)
ApplyFrom(D, rows, i) ==
  IF i > Len(KeyOrder) THEN D
  ELSE LET k == KeyOrder[i] IN
       ApplyFrom(IF k \in DOMAIN rows THEN ApplyOne(D, k, rows[k].v, rows[k].u) ELSE D,
                 rows, i + 1)

\* code: applyRemote
ApplyRemote(D, rows) == ApplyFrom(D, rows, 1)

\* code: push(). Returns the device state and the message to send, or None.
CanPush(D) == D.sock # None /\ D.inflight.id = None /\ D.dirty # {}
PushMsg(D) ==
  [t |-> "push", id |-> D.nextId,
   rows |-> [k \in D.dirty |-> [v |-> D.local[k], u |-> Upd(D.meta[k])]]]
AfterPush(D) ==
  IF CanPush(D)
  THEN [D EXCEPT !.inflight = [id |-> D.nextId,
                                sent |-> [k \in D.dirty |-> [h |-> D.local[k], u |-> Upd(D.meta[k])]]],
                 !.nextId = @ + 1]
  ELSE D

\* code: onMessage, a `rows` message (more is always false here).
OnRows(D, m) ==
  LET A == ApplyRemote(D, m.rows) IN
  IF m.cursor > A.cursor THEN [A EXCEPT !.cursor = m.cursor] ELSE A

\* code: onMessage, an `ack` for the push in flight.
AckMeta(D, m) ==
  LET sent == D.inflight.sent
      ok == DOMAIN sent \ DOMAIN m.newer
      meta2 == [k \in AllKeys |->
                  IF k \in ok THEN Meta(sent[k].h, Upd(D.meta[k]), sent[k].u) ELSE D.meta[k]]
      dirty2 == (D.dirty \ ok) \cup {k \in ok : IsDirty(meta2[k], D.local[k])}
  IN [D EXCEPT !.meta = meta2, !.dirty = dirty2, !.inflight = NoFlight]

AckCursor(D, m) ==
  IF m.range.has /\ D.cursor = m.range.from - 1
  THEN [D EXCEPT !.cursor = m.range.to]
  ELSE D

OnAck(D, m) ==
  IF m.id # D.inflight.id THEN D
  ELSE AckCursor(ApplyRemote(AckMeta(D, m), m.newer), m)

-----------------------------------------------------------------------------
(* Server side: SyncServer in packages/sync/src/server.ts, and the        *)
(* server's own writes in Colibri's src/worker/home.ts                    *)

NoRow == [has |-> FALSE, v |-> Del, u |-> 0, s |-> 0]
SrvVal(k) == IF srv[k].has THEN srv[k].v ELSE Del

\* code: commit(), the transaction. Folds the incoming rows in key order.
RECURSIVE CommitFrom(_, _, _, _)
CommitFrom(st, incoming, latest, i) ==
  IF i > Len(KeyOrder) THEN st
  ELSE LET k == KeyOrder[i] IN
    IF k \notin DOMAIN incoming THEN CommitFrom(st, incoming, latest, i + 1)
    ELSE
      LET u == Min(incoming[k].u, latest)
          stored == st.srv[k]
      IN IF stored.has /\ stored.u > u
         THEN CommitFrom([st EXCEPT !.newer = @ @@ (k :> [v |-> stored.v, u |-> stored.u, s |-> stored.s])],
                         incoming, latest, i + 1)
         ELSE CommitFrom([st EXCEPT !.seq = @ + 1,
                                    !.srv[k] = [has |-> TRUE, v |-> incoming[k].v, u |-> u, s |-> st.seq + 1],
                                    !.accepted = @ @@ (k :> [v |-> incoming[k].v, u |-> u, s |-> st.seq + 1])],
                         incoming, latest, i + 1)

Commit(incoming) ==
  CommitFrom([srv |-> srv, seq |-> seq,
              accepted |-> [k \in {} |-> Del], newer |-> [k \in {} |-> Del]],
             incoming, now + Lead, 1)

LastSeq(rows) == CHOOSE s \in {rows[k].s : k \in DOMAIN rows} :
                   \A k \in DOMAIN rows : rows[k].s <= s
FirstSeq(rows) == CHOOSE s \in {rows[k].s : k \in DOMAIN rows} :
                   \A k \in DOMAIN rows : rows[k].s >= s

\* code: commit(), the live update after the transaction.
\* A socket whose client end has closed drops what is sent to it.
LiveTo(n, sender) ==
  /\ n # sender
  /\ socks[n].caughtUp
  /\ socks[n].alive
  /\ n \notin gone

Broadcast(st, sender, out) ==
  IF DOMAIN st.accepted = {} THEN out
  ELSE [n \in DOMAIN out |->
          IF LiveTo(n, sender)
          THEN Append(out[n], [t |-> "rows", rows |-> st.accepted,
                               cursor |-> LastSeq(st.accepted)])
          ELSE out[n]]

Send(out, n, m) == IF n \in gone THEN out ELSE [out EXCEPT ![n] = Append(@, m)]

-----------------------------------------------------------------------------
Init ==
  /\ now = 0
  /\ dev = [d \in Devices |->
              IF StartOnline THEN [InitDev EXCEPT !.sock = FirstSock(d)] ELSE InitDev]
  /\ srv = [k \in AllKeys |-> NoRow]
  /\ seq = 0
  /\ socks = IF StartOnline THEN [n \in Online |-> [caughtUp |-> TRUE, alive |-> TRUE]]
             ELSE <<>>
  /\ gone = {}
  /\ c2s = IF StartOnline THEN [n \in Online |-> <<>>] ELSE <<>>
  /\ s2c = IF StartOnline THEN [n \in Online |-> <<>>] ELSE <<>>
  /\ hist = [edits   |-> 0,
             swrites |-> 0,
             sedits  |-> 0,
             newestT |-> [k \in DeviceKeys |-> -1],
             newestV |-> [k \in DeviceKeys |-> {}],
             written |-> [k \in DeviceKeys |-> {}]]

\* Real time passes.
TimePasses ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<dev, srv, seq, socks, gone, c2s, s2c, hist>>

\* code: a write to a pushed collection, then onLocalChanges.
\* Every edit is stamped, also one back to the contents the server holds.
DeviceEdits(d, k, val) ==
  LET D == dev[d]
      t == Max(now + Skew(d), D.clock + 1)  \* code: clock()
      known == D.meta[k]
  IN
  /\ hist.edits < MaxEdits
  /\ val # D.local[k]
  /\ FreshEdits => val \notin hist.written[k]
  /\ LET m == Meta(known.hash, t, known.at) IN
     dev' = [dev EXCEPT ![d] =
               [D EXCEPT !.local[k] = val,
                         !.meta[k] = m,
                         !.dirty = IF IsDirty(m, val) THEN @ \cup {k} ELSE @ \ {k},
                         !.clock = t]]
  \* history: the newest edit of each row, by the time its device gave it
  /\ hist' = [hist EXCEPT
                !.edits = @ + 1,
                !.newestT[k] = Max(@, t),
                !.newestV[k] = IF t > hist.newestT[k] THEN {val}
                               ELSE IF t = hist.newestT[k] THEN @ \cup {val} ELSE @,
                !.written[k] = @ \cup {val}]
  /\ UNCHANGED <<now, srv, seq, socks, gone, c2s, s2c>>

\* code: push(), from its debounce timer or from wake().
DevicePushes(d) ==
  LET D == dev[d] IN
  /\ CanPush(D)
  /\ c2s' = [c2s EXCEPT ![D.sock] = Append(@, PushMsg(D))]
  /\ dev' = [dev EXCEPT ![d] = AfterPush(D)]
  /\ UNCHANGED <<now, srv, seq, socks, gone, s2c, hist>>

\* code: connect(), then the socket's open event, which sends hello.
DeviceConnects(d) ==
  LET n == Len(socks) + 1 IN
  /\ dev[d].sock = None
  /\ Len(socks) < MaxConnects
  /\ socks' = Append(socks, [caughtUp |-> FALSE, alive |-> TRUE])
  /\ c2s' = Append(c2s, <<[t |-> "hello", cursor |-> dev[d].cursor]>>)
  /\ s2c' = Append(s2c, <<>>)
  /\ dev' = [dev EXCEPT ![d].sock = n]
  /\ UNCHANGED <<now, srv, seq, gone, hist>>

\* code: the socket's close event. What the device sent may still reach the
\* server; what the server sends from now on is lost.
DeviceLosesSocket(d) ==
  LET n == dev[d].sock IN
  /\ n # None
  /\ dev' = [dev EXCEPT ![d].sock = None, ![d].inflight = NoFlight]
  /\ gone' = gone \cup {n}
  /\ s2c' = [s2c EXCEPT ![n] = <<>>]
  /\ UNCHANGED <<now, srv, seq, socks, c2s, hist>>

\* code: onMessage. Messages from a socket that is not the current one are
\* ignored (`socket === current`); those sockets are in `gone` and get none.
DeviceReceives(d) ==
  LET D == dev[d]
      n == D.sock
  IN
  /\ n # None
  /\ s2c[n] # <<>>
  /\ LET m == Head(s2c[n])
         D2 == IF m.t = "rows" THEN OnRows(D, m)
               ELSE IF m.id # D.inflight.id THEN D
               ELSE OnAck(D, m)
         \* code: both handlers end with push(), unless the ack was stale.
         pushes == (m.t = "rows" \/ m.id = D.inflight.id) /\ CanPush(D2)
     IN /\ dev' = [dev EXCEPT ![d] = IF pushes THEN AfterPush(D2) ELSE D2]
        /\ c2s' = IF pushes THEN [c2s EXCEPT ![n] = Append(@, PushMsg(D2))] ELSE c2s
        /\ s2c' = [s2c EXCEPT ![n] = Tail(@)]
  /\ UNCHANGED <<now, srv, seq, socks, gone, hist>>

\* code: SyncServer.message, a hello: sendSince(), then caughtUp.
ServerHandlesHello(n) ==
  LET m == Head(c2s[n])
      fresh == {k \in AllKeys : srv[k].has /\ srv[k].s > m.cursor}
      page == [k \in fresh |-> [v |-> srv[k].v, u |-> srv[k].u, s |-> srv[k].s]]
      cur == IF fresh = {} THEN m.cursor ELSE LastSeq(page)
  IN
  /\ n <= Len(socks)
  /\ socks[n].alive
  /\ c2s[n] # <<>>
  /\ m.t = "hello"
  /\ s2c' = Send(s2c, n, [t |-> "rows", rows |-> page, cursor |-> cur])
  /\ socks' = [socks EXCEPT ![n].caughtUp = TRUE]
  /\ c2s' = [c2s EXCEPT ![n] = Tail(@)]
  /\ UNCHANGED <<now, dev, srv, seq, gone, hist>>

\* code: SyncServer.message, a push: acceptPush(), then write(): screen(),
\* then commit().
ServerHandlesPush(n) ==
  LET m == Head(c2s[n])
      st == Commit(m.rows)
      ack == [t |-> "ack", id |-> m.id,
              range |-> IF DOMAIN st.accepted = {} THEN [has |-> FALSE, from |-> 0, to |-> 0]
                        ELSE [has |-> TRUE, from |-> FirstSeq(st.accepted),
                              to |-> LastSeq(st.accepted)],
              newer |-> st.newer]
  IN
  /\ n <= Len(socks)
  /\ socks[n].alive
  /\ c2s[n] # <<>>
  /\ m.t = "push"
  /\ srv' = st.srv
  /\ seq' = st.seq
  /\ s2c' = Send(Broadcast(st, n, s2c), n, ack)
  /\ c2s' = [c2s EXCEPT ![n] = Tail(@)]
  /\ UNCHANGED <<now, dev, socks, gone, hist>>

\* code: SyncServer.close, from webSocketClose, after the client end closed. Anything not yet read
\* from that socket is lost.
ServerDropsSocket(n) ==
  /\ n <= Len(socks)
  /\ n \in gone
  /\ socks[n].alive
  /\ socks' = [socks EXCEPT ![n].alive = FALSE]
  /\ c2s' = [c2s EXCEPT ![n] = <<>>]
  /\ UNCHANGED <<now, dev, srv, seq, gone, s2c, hist>>

\* code: Colibri's upsertMember() or nudge(): sync.commit(rows, null, null).
ServerWrites(k, val) ==
  /\ hist.swrites < MaxServerWrites
  /\ ~(srv[k].has /\ srv[k].v = val)
  /\ LET st == Commit(k :> [v |-> val, u |-> Max(now, srv[k].u + 1)]) IN
     /\ srv' = st.srv
     /\ seq' = st.seq
     /\ s2c' = Broadcast(st, None, s2c)
  /\ hist' = [hist EXCEPT !.swrites = @ + 1]
  /\ UNCHANGED <<now, dev, socks, gone, c2s>>

\* code: Colibri's removeMember(): sync.commit(rows, null, null) on live chores,
\* with the member taken out of their rotation; the closed sockets are
\* DeviceLosesSocket. Cozycal's callTool(): sync.commit(book.syncRows(), null,
\* agent.id), where an assistant puts or removes a row of the owner's. A put may
\* create the row, or write the contents it holds; a remove needs a live row.
\* ToolBook.syncRows gives `now`, or max(now, stored.u + 1) when a version is
\* stored. Colibri's edits, with AnyServerEdit FALSE, are a subset: a live
\* row, new contents. An edit like any other, at the server's time.
ServerEditsRow(k, val) ==
  LET u == IF srv[k].has THEN Max(now, srv[k].u + 1) ELSE now IN
  /\ hist.sedits < MaxServerEdits
  /\ IF AnyServerEdit THEN val = Del => SrvVal(k) # Del
     ELSE srv[k].has /\ srv[k].v # Del /\ srv[k].v # val /\ val # Del
  /\ LET st == Commit(k :> [v |-> val, u |-> u]) IN
     /\ srv' = st.srv
     /\ seq' = st.seq
     /\ s2c' = Broadcast(st, None, s2c)
  /\ hist' = [hist EXCEPT
                !.sedits = @ + 1,
                !.newestT[k] = Max(@, u),
                !.newestV[k] = IF u > hist.newestT[k] THEN {val}
                               ELSE IF u = hist.newestT[k] THEN @ \cup {val} ELSE @,
                !.written[k] = @ \cup {val}]
  /\ UNCHANGED <<now, dev, socks, gone, c2s>>

\* Socket ids. A constant range, so that TLC names each server step in traces.
Sockets == 1..Max(MaxConnects, Cardinality(Devices))

Next ==
  \/ TimePasses
  \/ \E d \in Devices, k \in DeviceKeys, val \in Contents : DeviceEdits(d, k, val)
  \/ \E d \in Devices : DevicePushes(d)
  \/ \E d \in Devices : DeviceConnects(d)
  \/ \E d \in Devices : DeviceLosesSocket(d)
  \/ \E d \in Devices : DeviceReceives(d)
  \/ \E n \in Sockets : ServerHandlesHello(n)
  \/ \E n \in Sockets : ServerHandlesPush(n)
  \/ \E n \in Sockets : ServerDropsSocket(n)
  \/ \E k \in ServerKeys, val \in Vals : ServerWrites(k, val)
  \/ \E k \in DeviceKeys, val \in Contents : ServerEditsRow(k, val)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* Rules                                                                   *)

\* Every device is online and caught up, has nothing to send, and every
\* message has arrived.
Quiescent ==
  /\ \A d \in Devices :
       /\ dev[d].sock # None
       /\ socks[dev[d].sock].caughtUp
       /\ dev[d].inflight.id = None
       /\ dev[d].dirty = {}
       /\ s2c[dev[d].sock] = <<>>
  /\ \A n \in 1..Len(socks) : c2s[n] = <<>>

\* Once the household is quiet, every device shows what the server holds.
Agreement ==
  Quiescent => \A d \in Devices, k \in AllKeys : dev[d].local[k] = SrvVal(k)

\* Once the household is quiet, the server holds the newest edit of each row.
NewestEditWins ==
  Quiescent => \A k \in DeviceKeys : hist.newestT[k] >= 0 => SrvVal(k) \in hist.newestV[k]

\* Not a rule: TLC must find it broken, which shows quiet states with edits exist.
NeverQuietAfterEdits == ~(Quiescent /\ hist.edits > 0)

\* Devices are interchangeable when no clock runs ahead.
DeviceSymmetry == Permutations(Devices)

TypeOK ==
  /\ now \in 0..MaxTime
  /\ seq \in Nat
  /\ \A d \in Devices : dev[d].dirty \subseteq DeviceKeys
=============================================================================
