# Commercial direction (analysed 2026-12-15, not validated)

The station may become a product, and an invitation to download the ETM app. This is the reasoning, including the
arguments against, so a later decision does not start from zero. Market size and competitors were **not researched**
(competitor names below are from memory: check them).

## Two use cases, two businesses

| | Private gym / club (today) | Commercial gym |
|---|---|---|
| Use | log the training, analyse every lift | see your lift with a delay, download it |
| Buyer | serious lifter, coach with a gym, weightlifting / powerlifting club | gym owner or chain |
| Fit | strong: fixed angle makes pose / bar path / VBT reliable; auto-clips remove the "remember to film" step | weaker: few technique-obsessed members, long sales cycle, strangers in frame |
| Order | pilot first | only after the claim flow works and a legal review |

Target: powerlifters and weightlifters. They film constantly, care about technique, like sharing their best lifts, and
leave years of videos unused in their camera roll. The app (video lab) already works without a station: **the station
stays optional**, an accelerator and a funnel, never a prerequisite.

## Third use case: a competition in a local club (added 2026-12-16)

Athletes (and parents) want their recording afterwards. Today a volunteer films with a phone and sends files by chat,
with one angle and missing attempts. Goal: **a folder per athlete with every attempt, every angle**, delivered by link.

- **Why it may be the best wedge:** bounded event, consent is built in (registration), the pain is real and one-off, every
  athlete is a lead and receives the app invite together with the whole meet folder. A club can be sold one meet at a time.
- **What it needs:** several cameras recording continuously for the whole session (the ring buffer is not enough: cut a
  clip per attempt from all angles, same timestamps); a roster and lift order imported before the meet (CSV or meet
  software export, e.g. OpenLifter), so the station knows who is on the platform; the lift queue advancing by itself (next
  in order) with one-tap correction from a tablet or phone, so the operator is not a bottleneck; each clip tagged athlete,
  lift, attempt, and later the result (good lift / no lift); delivery as one link per athlete (QR on a printed sheet or
  sent by email), folder = angles x attempts, plus a zip for the club.
- **Counterarguments:** a missed or mislabelled attempt in front of the whole club is costly (reliability bar is higher
  than in training; keep a raw full-session recording per camera as a safety net, so any attempt can be re-cut); the
  operator workload during the meet; camera sync and Wi-Fi in a gym hall; revenue is per event or rental, not recurring;
  clubs have small budgets; a volunteer with a phone is the baseline to beat.
- **Design consequences:** a third station mode `meet` (continuous recording for the session, kept for days, not 24 h;
  no auto-detection needed, the queue gives the timing); a `meet/` folder in the station for roster, queue and export;
  the athlete folder is the same web page as the claim link of use case 2 (a list of clips instead of one).

Athlete identification (queue first, face as an optional second signal, GDPR art. 9): `athlete-identification.md`.

## Counterarguments (keep them in mind)

1. **Phones are free.** The station must beat a phone on a tripod. It only does if auto-clipping is reliable: too many
   false or missed clips and people go back to their phones. Auto-clip accuracy is the make-or-break metric.
2. **It is a hardware business.** Installs, Wi-Fi, SD card failures, remote updates, shipping, support. Pi + Tapo is a
   prototype; selling it needs PoE, an enclosure, remote management.
3. **Willingness to pay.** Lifters complain about technique but rarely pay for hardware. Gyms pay only for something
   they get: branded clips that members post = free marketing.
4. **Privacy (EU/GDPR).** Filming strangers needs consent, signage, and an answer on whether keypoints are biometric data.
5. **Identity.** Whose clip is it? A clumsy claim flow kills the commercial case.
6. **Competitors** (check): Perch, Vitruve, GymAware (VBT camera / sensor), delay-mirror systems.
7. **Focus.** The ETM app is already very wide; hardware can eat all the time.

## Design decisions that follow

1. **Opt-in recording, nothing kept unless claimed.** Commercial mode: a clip is cut only when someone starts a set
   (QR / NFC at the rack, or the phone remote), unclaimed clips are deleted after minutes, not 24 h. Private mode keeps
   today's behaviour (`CLIP_TTL_HOURS`). Needs a station *mode* (private | gym) in config.
2. **Claim by QR, no account needed.** The screen shows the replay + a QR code after a set. Scanning opens a web link
   with the clip (no install, no account); it expires in 24 h unless the lifter signs up to keep it. That is the funnel to
   the ETM app. Needs a public, signed, expiring clip URL (VPS side or tunnel) and a web page in `etm/apps/web`.
3. **Gym branding on the screen and clips.** Idle state shows the gym logo and name; clips carry a consistent overlay
   (bar path, speed, date, gym logo) and a small station watermark: every share is an ad. Exports 9:16 and 16:9.
4. **Screen UI for 3 m.** Large high-contrast type, no menus (already: the phone is the only remote).
5. **Visible recording indicator and a privacy page** ("nothing is kept unless you claim it") + signage template.
6. **Hardware for sale** (later): matte black enclosure, one status light, single PoE cable, mounting arm, remote
   management through the existing updater.
7. **Sub-brand.** One promise ("your lift, 8 seconds later"), a name separate from the broad ETM app. Name not chosen.

## Business model sketch
Gym pays per station per month; lifters claim clips for free; premium features of the app are the upsell.
Home / club lifter: kit or subscription, decided after the pilot.

## Pilot (before any branding spend)
3 to 5 clubs, one station each, 8 weeks. Metrics per station: share of sets clipped correctly, clips claimed per
session, shares per week, new app signups. Kill criteria set before it starts (suggested: under 80 % correct clips, or
under 1 signup per station per week).

## Build order
0. This document, `vision.md` principle 8. (done)
1. Station `mode` config (private | gym | meet) + short TTL for unclaimed clips in gym mode.
2. Claim flow: start-a-set trigger, replay + QR on screen, signed expiring web link, web page.
3. Branding: gym name / logo in config, idle screen, clip overlay + watermark.
4. Privacy page, signage, recording indicator.
5. Pilot instrumentation (the four metrics above) in the station log.
6. Meet mode: roster import, lift queue, continuous multi-angle recording, per-athlete folder link (can come first if a club offers a pilot).
7. Commercial gym only after 2 works and a legal review.
