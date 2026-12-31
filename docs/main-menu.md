# The doorway

Open the root with or without a save. A single HTML picture picks the landscape
[doorway](../public/menu/doorway.webp) or portrait [Dawn](../public/menu/dawn.webp)
before download. The transparent [wordmark](../public/menu/title.webp) keeps
its 3:1 aspect ratio. The first enabled command has the folded leaf until a player
points or tabs to a choice. The command order, 48 px targets, secondary links,
safe areas and natural vertical scroll survive rotation and enlarged text.
A lost image leaves an HTML heading and operable buttons. Phaser stays unloaded.

[Source and export notes](ongoing-projects/the-sky-below/art-notes.md) cover the wide painting.
Dawn and the wordmark come from the [original menu masters](art/issue-153/source/).
The two initial images total 265,372 bytes in landscape or 358,602 bytes in portrait.

`src/app/routes.ts` is the base-aware route classifier and bounded intent builder.
The production preload script applies the same route boundaries before requesting
engine chunks. Menu inspection imports validators/content through `menuSaves.ts`
and a side-effect-free run context, without importing app hosts. It creates no
sessions, RNG or writes and never exposes save bytes in DOM.

Menu actions use full-page navigation to the configured base root. A bare
`?game=dungeon` resumes the saved map or encounter and falls back to the menu
when no run is eligible. Dungeon actions such as `?game=dungeon&entry=new` consume
the `entry` request once and keep `game=dungeon` for reload.
Standalone battle and three-encounter run launch links include `entry=new`,
for example `/prototype/?game=run&entry=new`. Reloading those links starts a
fresh session. Their bare `?game=` URLs open the main menu.
New Game starts immediately when both dungeon save slots are empty. Otherwise it asks for confirmation over the
menu. The dungeon rechecks the reviewed saves before replacement and requests
confirmation again if they changed. If a confirmed replacement clears slots but
cannot publish its new save, existing recovery exports retain reviewed old bytes
and the destination opens recovery with unsaved status. Existing save keys/formats/rules
are unchanged.

Save inspection refreshes on focus, pageshow, storage changes and action. Menu
dialogs are native, support Escape and restore the invoking control's focus.
Settings reuses privacy controls; collection remains off on the menu. Mode return
links preserve pagehide cleanup. Dungeon departures consult explicit save/adoption
state, so rejected input cannot clear an unsaved warning. Terminal and startup
battle dialogs offer a Main menu button inside the modal.

The `main-menu.spec.ts` suite belongs to the default three-profile Chromium matrix
and the existing two-profile iPhone WebKit acceptance stage. Serial batch selection
includes it exactly once per Chromium project. Saved-game browser regressions use
the root selector, including the item fixture's moved durability cases. `/map`
remains inspection. Supported
explicit root `scene` diagnostics take precedence over `game`. The first `scene`
value controls both route resolution and scene startup; later values are ignored.
Unknown or duplicate
`game` values render the menu. Direct paths cannot select a persistent entry through
query parameters. `/battle`, `/run`, `/dungeon`, `/map` and supported explicit
scene diagnostics start fresh without inspecting or changing any saved-game slot
or menu-review handoff. Testing run/dungeon owners have no storage object;
standalone testing battles use `BattleSession` directly. Testing can still play,
restart and travel floors, and resets on reload. Save/recovery and unsaved-departure
controls belong to persistent root play. Audio and privacy preferences keep their
independent behavior.
