# MicTime GPIO specification (network, LWRP)

How a mixer or GPIO node on the network can start and stop MicTime with its contact closures. Version 1.0, 16 December 2026.

MicTime only **listens**. It opens a TCP connection to the device (port 93 unless you change it), subscribes to the GPIO lines and reads
the changes. It never sends `LOGIN` or any command that changes the state of the device, and needs no password. The feature is off until
you enter an address in *Settings → Signals → GPIO from the mixer*.

## What MicTime sends and reads

| Direction | Text (ASCII, lines ending in CR LF) | Meaning |
|---|---|---|
| MicTime → device | `ADD GPO` (or `ADD GPI`, as chosen) | subscribe to the lines: the device answers with the present state and then reports every change |
| device → MicTime | `BEGIN` … `END` and one line per port | the present state: ignored, it starts nothing |
| device → MicTime | `GPO 2 hHhlh` | **port 2** (1–16), then **one letter per pin**, five pins |

Letters of a state line: `l` steady low, `h` steady high, `L` the pin has just gone from high to low, `H` the pin has just gone from low to high.
Contacts are **active low**: `L` is *closed* and `H` is *open*. Only the capital letters act. Lines of other ports, of the other line type
(GPO / GPI), custom messages (`CMD:"…"`), errors and anything not shaped like a state line are ignored.

## What each change does

A pin change is a pair, **pin 1–5 and closed or open**. You assign it to *Start / stop*, *Start*, *Stop*, *Reset*, *Next step*, *Previous step*
or *Restart program* with **Learn** or by hand. A change that is not assigned does nothing; a release does nothing unless it is assigned
too. For a channel that stays on while the microphone is open, assign *Start* = pin N closed and *Stop* = pin N open. The rules are in
`src/trigger/lwrp.js` (`resolveGpio`) and covered by `dev/lwrp.test.mjs`.

## If the connection fails

MicTime shows *connecting*, *connected* or *not reachable, trying again*, and tries again by itself after 2, 4, 8, 15 and then every 30 seconds.
If the device does not answer on port 93, check the address, that the device's LWRP / GPIO service is enabled, and that no firewall blocks
the connection. If the monitor stays empty, try GPO instead of GPI (or the other way) and check the port number set on the device.

## What has been checked

| Item | Source | Status |
|---|---|---|
| TCP port 93, text protocol, `ADD GPI` / `ADD GPO`, `BEGIN` … `END` | Telos Alliance / Axia: "Using Windows Driver GPIO" and the IP-Audio Driver manual 2.4 (appendix B), 2009 | read |
| Meaning of `l` `h` `L` `H`, five pins per port, active low | same manuals | read |
| `LOGIN` is needed only for commands that change the device | same manuals | read; MicTime never sends it |
| Behaviour of a recent firmware, of a mixer console (not the PC driver) and of a real GPIO node | none | **Dati insufficienti per verificare**: no device was available. The parser and the connection were tested with the lines of the manuals and with a local program that plays the device |
| Multicast GPIO (UDP, no TCP) | Wikipedia lists UDP 2055 / 2060 on 239.192.255.4; no message format found | **not supported** |

The manuals are from 2009: a newer firmware may report more, or differently. If your device behaves otherwise, the *Pin changes received*
list in Settings shows what MicTime understood, and *Copy support info* (Help & About) and the logs folder help to report it.
