# MicTime console channel specification (network, LWCP)

How MicTime can start and stop the timer when a **channel of a console on the network opens and closes** (a microphone fader).
Version 1.0, 18 December 2026.

MicTime only **asks and listens**. It opens a TCP connection to the console (port 4010 unless you change it) and, twice a second, asks for the
state of the channels you assigned. It sends nothing else and changes nothing on the console. The feature is off until you enter an address in
*Settings → Signals → Console channel*.

## What MicTime sends and reads

| Direction | Text (ASCII, lines ending in CR LF) | Meaning |
|---|---|---|
| MicTime → console | `GET FaCH#1 ON_State` | asks if channel 1 (a fader) is on; sent every 500 ms for each channel in use |
| console → MicTime | `INDI FaCH#1 ON_State=ON` or `…=OFF` | the answer: the channel is on (open) or off (closed) |

A change is a state different from the previous answer for the same channel. **The first answer after connecting is only remembered**: a fader
that is already open when MicTime connects starts nothing. Lines of other channels, or of anything else, are ignored. Channel numbers 1 to 99.

## What each change does

A change is a pair, **channel and on or off**. You assign it to *Start / stop*, *Start*, *Stop*, *Reset*, *Next step*, *Previous step* or *Restart
program*. For a microphone fader: *Start* = channel N on, *Stop* = channel N off. In *one signal* mode, *Start / stop* with "channel N on" starts
and stops by turns on each opening. The rules are in `src/trigger/lwcp.js` (`resolveLwcp`) and covered by `dev/lwcp.test.mjs`.

## If the connection fails

MicTime shows *connecting*, *connected*, *connected but no answer* (the channel numbers are probably wrong, or the console does not answer on
this port) or *not reachable, trying again*, and tries again by itself after 2, 4, 8, 15 and then every 30 seconds. On a computer with two networks
(for example the office network and the audio network), the connection goes out by the network that reaches the address you entered: the
computer must have a route to it.

## What has been checked

| Item | Source | Status |
|---|---|---|
| Port 4010, the request `GET FaCH#N ON_State` and the answer `INDI FaCH#N ON_State=ON/OFF` | the monitoring script of a user of an Axia Qor.16 with an iQ console, working in the field from 29 October to 17 December 2026 (about 1,400 openings of one microphone fader logged) | read; MicTime does not copy its code, only the behaviour |
| The console does not send changes by itself | the same user's test scripts (he tried a subscription and listened, then chose to ask every half second) | **Dati insufficienti per verificare**: the written results of his tests were not available, so asking is the only way considered proven |
| Public documentation of the protocol (LWCP) | none found | **not read** |
| Other consoles or firmware | none | **not verified**: only the setup above was seen |
| Tests of MicTime | a local program that plays the console (`dev/lwcp.test.mjs`, `dev/e2e.mjs`) | passed; no real console has been connected by us |

If your console answers differently, *Changes received* in Settings shows what MicTime understood, and *Copy support info* (Help & About) and the logs folder help to report it.
