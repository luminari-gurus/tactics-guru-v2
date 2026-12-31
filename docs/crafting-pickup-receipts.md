# Crafting pickup safety

How a pile or gathering node in a dungeon reaches the account exactly once
(#890), whatever happens to the save or the tab.

## The account records what each dungeon has given

Account format 3 stores, beside the materials, one ledger per dungeon: for
each pile or node, how many units of each material have reached the account.
The ledger entry and its grant are one account write.

For one source, the dungeon save has the seeded `quantity` and what
`remaining` says is still on the ground:

1. Given so far is the larger of the ledger's figure and
   `quantity - remaining`.
2. Grant what is still owed, up to the space under 99, and add it to the
   ledger.
3. Whatever is still owed stays on the ground in the dungeon save.

A retry, a stale tab or an older dungeon save repeats the same sum and gets
nothing extra. If the account write lands and the dungeon write does not, the
next step or load settles the source. If the account goes back to an older
copy, units that already left the ground are not granted again.

## Closing a dungeon

A ledger can only be forgotten once its dungeon can never collect again. End
Run leaves a permanent marker, but defeat and New Game do not, so an old tab
can bring a replaced dungeon back.

A pickup therefore looks for ledgers whose dungeon is in neither save slot,
writes a permanent `tactics-guru:account:dungeon-closed:v1:<id>` key for each
and reads it back. Only then does the next grant drop that ledger. A dungeon
that is closed or ended still plays, but its materials stay on the ground
with a message. If a key cannot be written, the ledger stays.

## Locks

The Dungeon writer lock, then the Dungeon primary lock, then the account lock.
Pickup waits its turn for the primary lock, like any other save, because the
step that reached the pile is often still finishing its own work under it.
The account callback checks the exact Dungeon slots, the run and the account
again after queuing, and never takes a Dungeon lock.

## The two account copies

Each copy holds its materials and ledgers from the same moment, so either is
consistent alone. A readable main copy is used whatever state the backup is
in. A missing main copy falls back to the backup. An unreadable main copy is
left untouched and reported as needing recovery. Recovery can replace a
damaged main copy, but never a copy that is intact and only unreadable here: a
newer build may have written it.

This holds while materials can only be gained. #893 lets them be spent and
must review falling back to a copy from before a spend.

Format 4 adds the gear stash. It is written only once there is gear, so an
account without any still opens in the previous version of the game.

Format 1 (materials only) is still read. Format 2 was only written by
development builds and is refused, as are formats from newer builds.

## Rare gear that outlives its dungeon

The account also holds a stash of Rare, Epic and Legendary gear (#892). Each
piece keeps the instance ID it was made with, which starts with its dungeon's
ID. So the stash can never hold one piece twice.

1. **A dungeon ends.** Just before End Run, a defeat, a New Game or a removal
   is written, its Rare or better gear is written into its closed key. If that
   write cannot be confirmed, the ending is refused and nothing changes.
2. **The account collects it.** The gear is added to the stash in one account
   write, and then the key is cleared. If the account cannot be written, the
   gear waits in the key. A repeat adds nothing.
3. **A later dungeon uses it.** Taking a piece from the stash changes only the
   dungeon save. The stash still lists the piece, so ending or losing that
   dungeon cannot lose it. It cannot be traded for a blessing.

Common and Uncommon gear and all consumables end with the dungeon. The game
sets no limit on the stash.

The stash is listed under Owned items, and only when it holds something. New
ordinary dungeons can use it when the player is signed out at the start, and
taking gear needs a free place among the six. Found gear is always Common, so
the stash stays empty until crafting (#893) can make better gear.

## Who finds materials

A new ordinary dungeon holds materials and gathering nodes when the player is
signed out at its start. Signed-in players have no account storage until #899,
so their new dungeons hold none. If a player signs in later, what is left stays
on the ground with a message. Dungeons already in progress are unchanged, and
testing and tutorial routes never read or write the account.
