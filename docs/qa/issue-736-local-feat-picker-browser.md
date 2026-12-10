# #736: earned local Dungeon feat picker browser witness

**Passed December 10, 2026** on source `d85c380e75cc6d06e2ed5b59f689ca3a37a5e12b`
([#754](https://github.com/luminari-gurus/tactics-guru-v2/pull/754)).
One headless Chromium 156.0.8078.4 session driven with installed Playwright
1.64.1: portrait viewport 390 × 844 CSS pixels, device scale 2,
mobile/touch emulation on, plus browser keyboard input. No physical phone
or other browser engine was tested.

A temporary localhost-only Vite fixture mounted the real isolated host,
Dungeon Party and character sheets, and shared dialog/feat picker. The
fixture created a genuinely new tagged Dungeon (seed 34) with the existing
development grant and disposable handle. It used real cardinal movement,
accepted player commands and deterministic enemy turns, not authored XP or
mocked DOM. The Elite and Normal wins took 20 and 21 player commands,
respectively. The helper drove combat through the host, not through a
browser battle HUD. No off-origin requests, page exceptions, or browser
local/session storage keys were observed. The temporary fixture was removed.

| Step | Observed result |
| --- | --- |
| Start and earn | Revision 0 began at Level 1, zero XP and no chooser. After the Elite win there was still no chooser. The Normal win brought each hero to 85 XP at revision 2. Party offered one choice each for Fighter and Ranger, with no Mage choice. |
| Keyboard | On Fighter, Tab visited the radio group once, then Not now. Shift+Tab returned to the radio; Arrow Right tentatively selected Taunt, with Confirm next in the tab order. Escape returned focus to Party and left both save slots byte-identical. |
| Touch defer | Reopening started with no draft. Tapping Not now returned focus to the Party launcher without changing either slot. |
| Touch confirm | A real tap selected Pinning Shot. Tapping its reachable 44 CSS-pixel Confirm button saved revision 3 exactly once and moved the reviewed revision 2 bytes to backup. XP, HP and recorded loot were unchanged. |
| Remount | The new host reread the same isolated save handle without writing. The Ranger sheet showed Pinning Shot but not Mark Target; only the remaining Fighter picker was offered. Mage remained unavailable. |

This qualifies the bounded development Party path, not production
activation, a browser page reload after the disposable handle is lost,
active-fight persistence, or a saved reward-screen interaction. The
verified first-floor encounters produced ground loot.
