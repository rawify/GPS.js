![GPS.js](https://github.com/rawify/GPS.js/blob/main/res/logo.png?raw=true "JavaScript GPS parser")

[![npm package](https://img.shields.io/npm/v/gps.svg?style=flat)](https://www.npmjs.com/package/gps)
[![MIT license](https://img.shields.io/badge/license-MIT-brightgreen.svg)](https://opensource.org/licenses/MIT)

# GPS.js

GPS.js is a typed NMEA 0183 parser for GPS and GNSS receivers. It parses individual sentences, consumes arbitrarily split streams, emits sentence-specific events, and maintains a normalized receiver state.

The library handles supplied NMEA text only. Opening serial devices, sockets, and other transports remains an application concern.

Project page: [raw.org/software/libraries/gps-js](https://raw.org/software/libraries/gps-js/)

## Installation

GPS.js requires Node.js 20 or newer.

```bash
npm install gps
```

## Quick Start

```javascript
import GPS from 'gps';

const gps = new GPS();

gps.on('GGA', fix => {
  console.log(fix.lat, fix.lon, fix.alt);
});

gps.update(
  '$GPGGA,224900.000,4832.3762,N,00903.5393,E,1,04,7.8,498.6,M,48.0,M,,0000*5E'
);
```

CommonJS is supported as well:

```javascript
const GPS = require('gps');
const gps = new GPS();
```

The package includes TypeScript declarations. Event names narrow callback payloads automatically:

```typescript
import GPS from 'gps';

const gps = new GPS();

gps.on('RMC', record => {
  record.speed;     // number | null, in km/h
  record.navStatus; // safe | caution | unsafe | not valid | null
});
```

## Parsing Sentences

Use `GPS.Parse()` when accumulated receiver state and events are unnecessary:

```javascript
import GPS from 'gps';

const sentence = '$GPGGA,224900.000,4832.3762,N,00903.5393,E,1,04,7.8,498.6,M,48.0,M,,0000*5E';
const fix = GPS.Parse(sentence);

if (fix && fix.valid && fix.type === 'GGA') {
  console.log(fix.lat, fix.lon, fix.alt);
}
```

`GPS.Parse()` returns `false` for unsupported or structurally rejected input, including lines that arrived so corrupted that their fields cannot be read. A recognized sentence with a bad checksum is returned with `valid: false`. A sentence with a correct checksum but invalid content, such as an unknown mode letter, throws an `Error`.

`gps.update()` emits recognized checksum-invalid records so applications can inspect reception errors, but does not merge them into `gps.state` or multipart TXT buffers. Rejected input, checksum-invalid input, and sentences that throw all increment `state.errors`.

## Streaming Input

`updatePartial()` buffers incomplete chunks, accepts CRLF or LF delimiters, and skips noise in front of a `$`, such as binary receiver output:

```javascript
const gps = new GPS();

gps.on('data', record => console.log(record));

gps.updatePartial('$GPGGA,224900.000,4832.3762,N,');
gps.updatePartial('00903.5393,E,1,04,7.8,498.6,M,48.0,M,,0000*5E\r\n');
```

If a sentence in a chunk throws, the remaining complete lines are still processed before the first error is re-thrown. Input that contains no line break for 64 KiB is discarded.

## Events

Subscribe to `data` for every parsed sentence or use a sentence identifier such as `GGA`, `RMC`, or `GSV`:

```javascript
const onFix = fix => console.log(fix);

gps.on('GGA', onFix);
gps.off('GGA', onFix);
gps.off('GGA'); // Remove every GGA listener.

gps.once('RMC', rmc => console.log('First date:', rmc.time));
```

`on()`, `once()`, and `off()` return the receiver instance for chaining. Listeners added or removed while an event is being emitted take effect from the next sentence on.

## Receiver State

`gps.state` is updated in place as valid sentences arrive. It includes counters and the latest available navigation values:

```javascript
gps.on('data', record => {
  if (record.valid) {
    console.log(gps.state.lat, gps.state.lon, gps.state.speed);
  }
});
```

Depending on the received sentences, state may contain `time`, `lat`, `lon`, `alt`, `geoidal`, `speed`, `track`, `heading`, `fix`, `quality`, `satsUsed`, dilution values, active satellite IDs of all GNSS systems, and visible satellite records. Snapshot values when historical states are needed.

Sentences such as `GGA`, `GLL`, and `GNS` carry only a time of day, so `GPS.Parse()` dates them with the current UTC day. In `gps.state`, they take the date of the preceding `RMC` or `ZDA` instead and roll over at midnight, which keeps replayed logs consistent.

## Supported Sentences

| Sentence | Data |
| --- | --- |
| `GGA` | Fix position, quality, altitude, and dilution |
| `GSA` | Fix mode, active satellites, dilution, and GNSS system |
| `RMC` | Position, speed, track, date, mode, and navigation status |
| `VTG` | True/magnetic track and speed |
| `GSV` | Satellites in view, signal strength, and GNSS system |
| `GLL` | Geographic position and status |
| `ZDA` | UTC date/time and local offset |
| `GST` | Position error statistics |
| `HDT` | Heading relative to true north |
| `GRS` | Range residuals |
| `GBS` | Satellite fault detection data |
| `GNS` | Multi-constellation fix data |
| `TXT` | Single-part and multipart receiver text |

GPS, GLONASS, Galileo, BeiDou, QZSS, and NavIC identifiers are normalized where the sentence provides enough information.

Every parsed record includes:

- `type`: the sentence identifier
- `raw`: the original sentence
- `valid`: whether the checksum matches

Blank optional numeric fields are represented as `null` rather than `NaN`.

## Geospatial Helpers

Coordinates use decimal degrees. Distances are in kilometers and headings use compass degrees, with north at `0` and east at `90`.

```javascript
const distance = GPS.Distance(48.8566, 2.3522, 51.5074, -0.1278);
const heading = GPS.Heading(48.8566, 2.3522, 51.5074, -0.1278);

const routeLength = GPS.TotalDistance([
  { lat: 48.8566, lon: 2.3522 },
  { lat: 50.1109, lon: 8.6821 },
  { lat: 51.5074, lon: -0.1278 }
]);

// The point 10 km due east of Paris
const point = GPS.Destination(48.8566, 2.3522, 90, 10);
```

`Distance()` uses the haversine formula on a spherical Earth model. It is suitable for navigation estimates, not survey-grade ellipsoidal geodesy. `Destination()` is its inverse: it follows a great circle from a start point with an initial heading for a given distance.

## Sending Commands

`GPS.Checksum()` returns the two-digit checksum of a sentence, which receivers require for configuration commands:

```javascript
const command = '$PMTK220,1000'; // 1 Hz update rate on MediaTek receivers

port.write(`${command}*${GPS.Checksum(command)}\r\n`);
```

A leading `$` or `!` and anything from `*` on are ignored.

## Browser Usage

The browser IIFE exposes a global `GPS` constructor and also supports AMD loaders:

```html
<script src="https://unpkg.com/gps/dist/gps.min.js"></script>
<script>
  const gps = new GPS();
</script>
```

The browser ESM build is available through the `gps/browser` package export:

```javascript
import GPS from 'gps/browser';
```

Published artifacts are:

- `dist/gps.js`: CommonJS
- `dist/gps.mjs`: ES module
- `dist/gps.min.js`: minified browser IIFE with AMD support
- `dist/gps.min.mjs`: minified browser ES module

## Development

```bash
npm install
npm test
```

`npm test` runs strict TypeScript checking, builds every distribution, validates CommonJS and ESM type consumers, and executes the runtime and distribution suites.

## License

Copyright (c) 2026 [Robert Eisele](https://raw.org/)

Licensed under the MIT License.
