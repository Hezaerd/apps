-------------------------------- MODULE Sync --------------------------------
(***************************************************************************)
(* The sync protocol between their devices and the Notebook Durable Object. *)
(*                                                                         *)
(*   Device side: src/app/sync/engine.ts and src/app/sync/rows.ts          *)
(*   Server side: src/worker/notebook.ts (fetch, webSocketMessage,         *)
(*                sendSince, acceptPush, commit, callTool)                 *)
(*   Wire format: src/shared/protocol.ts                                   *)
(*                                                                         *)
(* Each action below names the function it models. One action is one     *)
(* synchronous run of that function: JavaScript and a Durable Object both  *)
(* run one handler to the end before the next one starts.                  *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
    Devices,    \* their devices, such as {"ipad", "iphone"}
    Keys,       \* row keys, 1..N (numbers, so a push lists them in a fixed order)
    MaxEdits,   \* bound: how many edits happen in total, across devices
    MaxDrops,   \* bound: how many times a connection is lost, across devices
    Del,        \* rows.ts DELETED: the hash of a row that does not exist
    NoHash,     \* RowMeta.hash === null: the server never had this row
    None        \* undefined or null for meta, inflight and range

(* A row's content is the time of the edit that wrote it, or Del. Two     *)
(* versions with the same content have the same hash (rows.ts hashRow).    *)
Content == (1..MaxEdits) \cup {Del}

VARIABLES
    \* ----- each device: engine.ts module state and their collections -----
    local,     \* local[d][k]: the row in their collections (COLLECTIONS), or Del
    meta,      \* meta[d][k]: RowMeta {hash, updatedAt} as [hash, at], or None
    dirty,     \* dirty[d]: the `dirty` set
    cursor,    \* cursor[d]: the `cursor`
    conn,      \* conn[d]: TRUE while `socket` is set and open
    inflight,  \* inflight[d]: `inflight` as [id, sent], or None
    pushId,    \* pushId[d]: `nextPushId`
    \* ----- the Notebook -----
    store,     \* store[k]: the `rows` table row [v, u, s], or None
    caughtUp,  \* caughtUp[d]: d's socket has the SocketState caughtUp attachment
    \* ----- the network: one WebSocket per device, FIFO each way -----
    toSrv,     \* toSrv[d]: ClientMessages sent by d, not yet handled
    toDev,     \* toDev[d]: ServerMessages sent to d, not yet handled
    \* ----- bookkeeping for the bounds and the properties -----
    now,       \* the true time; every edit happens at a later time
    drops,     \* connections lost so far
    latest     \* latest[k]: the content of the newest edit to k (Del if none)

dev == <<local, meta, dirty, cursor, conn, inflight, pushId>>
vars == <<local, meta, dirty, cursor, conn, inflight, pushId,
          store, caughtUp, toSrv, toDev, now, drops, latest>>

-----------------------------------------------------------------------------
(* rows.ts *)

\* isDirty(meta, localHash)
IsDirty(m, h) == IF m = None THEN h # Del ELSE m.hash # h

\* mergeRemote(meta, localHash, remoteHash, remoteUpdatedAt)
Merge(m, h, rh, ru) ==
    IF h = rh THEN "same"
    ELSE IF IsDirty(m, h) /\ (IF m = None THEN 0 ELSE m.at) > ru THEN "keep-local"
    ELSE "take-remote"

AtOf(m) == IF m = None THEN 0 ELSE m.at

Max(a, b) == IF a > b THEN a ELSE b

ServerVal(k) == IF store[k] = None THEN Del ELSE store[k].v
MaxSeq == LET ss == {store[k].s : k \in {j \in Keys : store[j] # None}}
          IN IF ss = {} THEN 0 ELSE CHOOSE s \in ss : \A t \in ss : t <= s

(* engine.ts applyRemote(rows) on device d, starting from the given      *)
(* collections, meta and dirty set. Rows in one message have distinct    *)
(* keys, so each key is decided on its own. Returns the three results.   *)
ApplyRemote(rows, l, m, dy) ==
    LET rowFor(k) == CHOOSE r \in rows : r.k = k
        has(k)    == \E r \in rows : r.k = k
        dec(k)    == Merge(m[k], l[k], rowFor(k).v, rowFor(k).u)
        moved(k)  == has(k) /\ dec(k) # "keep-local"
    IN [ local |-> [k \in Keys |-> IF moved(k) THEN rowFor(k).v ELSE l[k]],
         meta  |-> [k \in Keys |-> IF moved(k)
                                   THEN [hash |-> rowFor(k).v, at |-> rowFor(k).u]
                                   ELSE m[k]],
         dirty |-> dy \ {k \in Keys : moved(k)} ]

-----------------------------------------------------------------------------
Init ==
    /\ local    = [d \in Devices |-> [k \in Keys |-> Del]]
    /\ meta     = [d \in Devices |-> [k \in Keys |-> None]]
    /\ dirty    = [d \in Devices |-> {}]
    /\ cursor   = [d \in Devices |-> 0]
    /\ conn     = [d \in Devices |-> FALSE]
    /\ inflight = [d \in Devices |-> None]
    /\ pushId   = [d \in Devices |-> 1]
    /\ store    = [k \in Keys |-> None]
    /\ caughtUp  = [d \in Devices |-> FALSE]
    /\ toSrv    = [d \in Devices |-> <<>>]
    /\ toDev    = [d \in Devices |-> <<>>]
    /\ now      = 0
    /\ drops    = 0
    /\ latest   = [k \in Keys |-> Del]

-----------------------------------------------------------------------------
(* They changes row k on device d: an insert, an update or a delete in a  *)
(* collection, seen by engine.ts onLocalChanges. clock() gives the time. *)
YouEdit(d, k, c) ==
    /\ now < MaxEdits
    /\ LET t     == now + 1
           new   == IF c = "write" THEN t ELSE Del
           known == meta[d][k]
       IN /\ c = "delete" => local[d][k] # Del
          /\ local'  = [local EXCEPT ![d][k] = new]
          /\ IF known # None /\ known.hash = new
               THEN /\ dirty' = [dirty EXCEPT ![d] = @ \ {k}]
                    /\ UNCHANGED meta
               ELSE /\ meta' = [meta EXCEPT ![d][k] =
                                  [hash |-> IF known = None THEN NoHash ELSE known.hash,
                                   at   |-> t]]
                    /\ dirty' = [dirty EXCEPT ![d] = @ \cup {k}]
          /\ now'    = t
          /\ latest' = [latest EXCEPT ![k] = new]
    /\ UNCHANGED <<cursor, conn, inflight, pushId, store, caughtUp, toSrv, toDev, drops>>

(* engine.ts connect(): the socket opens; the 'open' listener sends hello *)
(* with the cursor. notebook.ts fetch() accepted the socket before that,  *)
(* with no attachment, so it is not caught up yet.                        *)
DeviceConnects(d) ==
    /\ ~conn[d]
    /\ conn'     = [conn EXCEPT ![d] = TRUE]
    /\ caughtUp' = [caughtUp EXCEPT ![d] = FALSE]
    /\ toSrv'   = [toSrv EXCEPT ![d] = <<[t |-> "hello", cursor |-> cursor[d]]>>]
    /\ toDev'   = [toDev EXCEPT ![d] = <<>>]
    /\ UNCHANGED <<local, meta, dirty, cursor, inflight, pushId, store, now, drops, latest>>

(* The connection is lost, or the app is closed: the 'close' listener    *)
(* clears socket and inflight. Messages not yet handled are lost.        *)
ConnectionDrops(d) ==
    /\ conn[d]
    /\ drops < MaxDrops
    /\ conn'     = [conn EXCEPT ![d] = FALSE]
    /\ caughtUp'  = [caughtUp EXCEPT ![d] = FALSE]
    /\ inflight' = [inflight EXCEPT ![d] = None]
    /\ toSrv'    = [toSrv EXCEPT ![d] = <<>>]
    /\ toDev'    = [toDev EXCEPT ![d] = <<>>]
    /\ drops'    = drops + 1
    /\ UNCHANGED <<local, meta, dirty, cursor, pushId, store, now, latest>>

(* engine.ts push(): sends the dirty rows with their updatedAt. Its      *)
(* callers (the 300 ms timer, rows with more=false, an ack, wake) only   *)
(* decide when; push() itself checks the guard.                         *)
DevicePushes(d) ==
    /\ conn[d] /\ inflight[d] = None /\ dirty[d] # {}
    /\ LET rows == {[k |-> k, v |-> local[d][k], u |-> AtOf(meta[d][k])] : k \in dirty[d]}
       IN toSrv' = [toSrv EXCEPT ![d] = Append(@, [t |-> "push", id |-> pushId[d], rows |-> rows])]
    /\ inflight' = [inflight EXCEPT ![d] =
                      [id |-> pushId[d], sent |-> [k \in dirty[d] |-> local[d][k]]]]
    /\ pushId'   = [pushId EXCEPT ![d] = @ + 1]
    /\ UNCHANGED <<local, meta, dirty, cursor, conn, store, caughtUp, toDev, now, drops, latest>>

(* engine.ts onMessage(), a 'rows' message: applyRemote, then the cursor *)
(* moves forward to message.cursor.                                      *)
DeviceGetsRows(d) ==
    /\ toDev[d] # <<>>
    /\ LET msg == Head(toDev[d])
           res == ApplyRemote(msg.rows, local[d], meta[d], dirty[d])
       IN /\ msg.t = "rows"
          /\ local'  = [local EXCEPT ![d] = res.local]
          /\ meta'   = [meta EXCEPT ![d] = res.meta]
          /\ dirty'  = [dirty EXCEPT ![d] = res.dirty]
          /\ cursor' = [cursor EXCEPT ![d] = IF msg.cursor > @ THEN msg.cursor ELSE @]
    /\ toDev' = [toDev EXCEPT ![d] = Tail(@)]
    /\ UNCHANGED <<conn, inflight, pushId, store, caughtUp, toSrv, now, drops, latest>>

(* engine.ts onMessage(), an 'ack': rows the server took now match what  *)
(* it holds (setMeta, track); then applyRemote(newer); then the cursor   *)
(* skips over our own rows when nothing else came in between.            *)
DeviceGetsAck(d) ==
    /\ toDev[d] # <<>>
    /\ LET msg == Head(toDev[d]) IN
       /\ msg.t = "ack"
       /\ IF inflight[d] # None /\ msg.id = inflight[d].id
            THEN LET sent    == inflight[d].sent
                     refused == {r.k : r \in msg.newer}
                     took    == DOMAIN sent \ refused
                     m1  == [k \in Keys |-> IF k \in took
                                            THEN [hash |-> sent[k], at |-> AtOf(meta[d][k])]
                                            ELSE meta[d][k]]
                     dy1 == (dirty[d] \ took) \cup {k \in took : IsDirty(m1[k], local[d][k])}
                     res == ApplyRemote(msg.newer, local[d], m1, dy1)
                 IN /\ local'    = [local EXCEPT ![d] = res.local]
                    /\ meta'     = [meta EXCEPT ![d] = res.meta]
                    /\ dirty'    = [dirty EXCEPT ![d] = res.dirty]
                    /\ inflight' = [inflight EXCEPT ![d] = None]
                    /\ cursor'   = [cursor EXCEPT ![d] =
                                      IF msg.range # None /\ @ = msg.range.from - 1
                                      THEN msg.range.to ELSE @]
            ELSE UNCHANGED <<local, meta, dirty, inflight, cursor>>
    /\ toDev' = [toDev EXCEPT ![d] = Tail(@)]
    /\ UNCHANGED <<conn, pushId, store, caughtUp, toSrv, now, drops, latest>>

-----------------------------------------------------------------------------
(* notebook.ts webSocketMessage, a hello: sendSince(socket, cursor) sends *)
(* every row with a larger seq and the seq of the last one, in one page  *)
(* (PULL_PAGE = 500); then the socket is marked caughtUp.                *)
ServerHandlesHello(d) ==
    /\ toSrv[d] # <<>>
    /\ LET msg  == Head(toSrv[d])
           ks   == {k \in Keys : store[k] # None /\ store[k].s > msg.cursor}
           rows == {[k |-> k, v |-> store[k].v, u |-> store[k].u, s |-> store[k].s] : k \in ks}
           last == IF ks = {} THEN msg.cursor
                   ELSE CHOOSE s \in {r.s : r \in rows} : \A r \in rows : r.s <= s
       IN /\ msg.t = "hello"
          /\ toDev' = [toDev EXCEPT ![d] = Append(@, [t |-> "rows", rows |-> rows, cursor |-> last])]
    /\ toSrv'    = [toSrv EXCEPT ![d] = Tail(@)]
    /\ caughtUp' = [caughtUp EXCEPT ![d] = TRUE]
    /\ UNCHANGED <<dev, store, now, drops, latest>>

(* notebook.ts acceptPush(sender, id, incoming), which calls             *)
(* commit(incoming, sender): in one db.transaction (Drizzle runs it as   *)
(* ctx.storage.transactionSync), a row is refused when the stored one    *)
(* has a larger u; every other row gets the next seq. Then the accepted  *)
(* rows to every other socket in ctx.getWebSockets() that is caughtUp,   *)
(* and the ack to the sender.                                            *)
ServerHandlesPush(d) ==
    /\ toSrv[d] # <<>>
    /\ LET msg      == Head(toSrv[d])
           seq0     == MaxSeq
           refused  == {r \in msg.rows : store[r.k] # None /\ store[r.k].u > r.u}
           taken    == msg.rows \ refused
           n        == Cardinality(taken)
           seqOf(k) == seq0 + Cardinality({r \in taken : r.k <= k})
           newer    == {[k |-> r.k, v |-> store[r.k].v, u |-> store[r.k].u, s |-> store[r.k].s]
                         : r \in refused}
           sent     == {[k |-> r.k, v |-> r.v, u |-> r.u, s |-> seqOf(r.k)] : r \in taken}
           range    == IF n = 0 THEN None ELSE [from |-> seq0 + 1, to |-> seq0 + n]
           ack      == [t |-> "ack", id |-> msg.id, range |-> range, newer |-> newer]
           update   == [t |-> "rows", rows |-> sent, cursor |-> seq0 + n]
       IN /\ msg.t = "push"
          /\ store' = [k \in Keys |->
                         IF \E r \in taken : r.k = k
                         THEN LET r == CHOOSE x \in taken : x.k = k
                              IN [v |-> r.v, u |-> r.u, s |-> seqOf(k)]
                         ELSE store[k]]
          /\ toDev' = [e \in Devices |->
                         IF e = d THEN Append(toDev[e], ack)
                         ELSE IF caughtUp[e] /\ n > 0 THEN Append(toDev[e], update)
                         ELSE toDev[e]]
    /\ toSrv' = [toSrv EXCEPT ![d] = Tail(@)]
    /\ UNCHANGED <<dev, caughtUp, now, drops, latest>>

(* notebook.ts callTool(name, args), a tool that writes row k: in one    *)
(* turn the tool reads the stored row, then commit(rows, null) stores    *)
(* its write at u = max(now, storedU + 1). With no sender there is no    *)
(* ack: every caughtUp socket gets the live update. A delete tool        *)
(* refuses a row that does not exist. The write is made on their behalf,   *)
(* so it is their newest edit of k.                                        *)
AssistantWrites(k, c) ==
    /\ now < MaxEdits
    /\ LET t      == now + 1
           new    == IF c = "write" THEN t ELSE Del
           u      == IF store[k] = None THEN t ELSE Max(t, store[k].u + 1)
           s      == MaxSeq + 1
           update == [t |-> "rows", rows |-> {[k |-> k, v |-> new, u |-> u, s |-> s]},
                      cursor |-> s]
       IN /\ c = "delete" => ServerVal(k) # Del
          /\ store' = [store EXCEPT ![k] = [v |-> new, u |-> u, s |-> s]]
          /\ toDev' = [e \in Devices |->
                         IF caughtUp[e] THEN Append(toDev[e], update) ELSE toDev[e]]
          /\ now'    = t
          /\ latest' = [latest EXCEPT ![k] = new]
    /\ UNCHANGED <<dev, caughtUp, toSrv, drops>>

-----------------------------------------------------------------------------
Next ==
    \/ \E d \in Devices :
           \/ \E k \in Keys, c \in {"write", "delete"} : YouEdit(d, k, c)
           \/ DeviceConnects(d)
           \/ ConnectionDrops(d)
           \/ DevicePushes(d)
           \/ DeviceGetsRows(d)
           \/ DeviceGetsAck(d)
           \/ ServerHandlesHello(d)
           \/ ServerHandlesPush(d)
    \/ \E k \in Keys, c \in {"write", "delete"} : AssistantWrites(k, c)

Spec == Init /\ [][Next]_vars

\* Their two devices run the same code, so TLC may treat swapped devices as one state.
DeviceSymmetry == Permutations(Devices)

-----------------------------------------------------------------------------
(* Properties *)

(* Every device is online, has nothing left to send, and nothing is on   *)
(* the wire: sync has nothing more to do until they edits again.          *)
Quiet ==
    \A d \in Devices :
        conn[d] /\ toSrv[d] = <<>> /\ toDev[d] = <<>> /\ inflight[d] = None /\ dirty[d] = {}

(* Converged: once sync is quiet, both devices show every row as the     *)
(* Notebook holds it, and that is their newest edit of the row.            *)
Converged ==
    Quiet => \A k \in Keys : /\ ServerVal(k) = latest[k]
                             /\ \A d \in Devices : local[d][k] = latest[k]

(* NoLostEdit: at every moment, their newest edit of a row is either in    *)
(* the Notebook or still waiting to be sent on the device that made it.  *)
NoLostEdit ==
    \A k \in Keys :
        \/ ServerVal(k) = latest[k]
        \/ \E d \in Devices : local[d][k] = latest[k] /\ k \in dirty[d]

DormantKey == 0

ReconciledDirty(d) ==
    LET known == [k \in Keys \cup {DormantKey} |->
                    IF k = DormantKey THEN [hash |-> 1, at |-> 0] ELSE meta[d][k]]
    IN {k \in DOMAIN known : k \in Keys /\
          IsDirty(known[k], IF k = DormantKey THEN Del ELSE local[d][k])}

(* The `dirty` set is exactly what reconcile() rebuilds from meta and    *)
(* the collections, so an app restart acts like a reconnect.             *)

DirtyMatchesMeta ==
    \A d \in Devices : dirty[d] = ReconciledDirty(d)

=============================================================================
