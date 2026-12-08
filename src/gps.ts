/**
 * @license GPS.js v0.10.0 12/8/2026
 * https://raw.org/software/libraries/gps-js/
 *
 * Copyright (c) 2026, Robert Eisele (https://raw.org/)
 * Licensed under the MIT license.
 **/

import type {
  FAAMode,
  GGAQuality,
  GPSState,
  LatLon,
  NavigationStatus,
  NMEA,
  NMEAByType,
  Satellite,
  TXT,
} from './types';

export type {
  FAAMode,
  GBS,
  GGA,
  GGAQuality,
  GLL,
  GNS,
  GRS,
  GSA,
  GST,
  GPSState,
  GSV,
  HDT,
  LatLon,
  NavigationStatus,
  NMEA,
  NMEAByType,
  RMC,
  Satellite,
  TXT,
  VTG,
  ZDA,
} from './types';

const D2R = Math.PI / 180;
const KNOTS_TO_KMH = 1.852;
const EARTH_RADIUS = 6372.8; // km
const DAY = 86400000; // ms

const SATELLITE_TIMEOUT = 3000; // ms a satellite stays visible after its last GSV
const TXT_TIMEOUT = 10000; // ms until an incomplete multipart TXT is dropped
const MAX_PENDING = 65536; // chars buffered without a newline before they count as noise

// Character codes
const CR = 0x0D;
const DOLLAR = 0x24; // $
const COMMA = 0x2C; // ,
const CHAR_0 = 0x30;
const CHAR_9 = 0x39;
const CHAR_A = 0x61; // a
const CHAR_F = 0x66; // f

const INVALID_TEXT_CHARACTER = /[\r\n$*,!\\~\u007F]/;

interface SatelliteEntry {
  satellite: Satellite;
  seenAt: number;
}

interface TXTBuffer {
  total: number;
  parts: Array<string | null>;
  received: number;
  timer: ReturnType<typeof setTimeout> | null;
}

type SentencePayload<T extends NMEA> = T extends NMEA ? Omit<T, 'raw' | 'valid' | 'type'> : never;
type Parser<T extends NMEA = NMEA> = (sentence: string, fields: string[]) => SentencePayload<T>;
type ParserRegistry = { [Type in keyof NMEAByType]: Parser<NMEAByType[Type]> };
export type GPSListener<T extends NMEA = NMEA> = (data: T) => void;
type StoredGPSListener = GPSListener<NMEA> & { listener?: GPSListener<NMEA> };
type InternalGPSState = GPSState & { txtBuffer: Record<string, TXTBuffer> };

/* ------------------------------------------------------------------------ */
/* Code tables                                                               */
/* ------------------------------------------------------------------------ */

const SYSTEM_NAMES = ['unknown', 'GPS', 'GLONASS', 'Galileo', 'BeiDou', 'QZSS', 'NavIC'];

const GGA_QUALITY: ReadonlyArray<GGAQuality | null> = [
  null, // 0: no fix
  'fix', // 1: SPS fix
  'dgps-fix', // 2: differential fix
  'pps-fix', // 3: PPS fix
  'rtk', // 4: RTK fixed
  'rtk-float', // 5: RTK float
  'estimated', // 6: dead reckoning
  'manual', // 7
  'simulated', // 8
];

const GSA_FIX: ReadonlyArray<'2D' | '3D' | null | undefined> = [
  undefined, // 0: not defined
  null, // 1: no fix
  '2D',
  '3D',
];

const GSA_MODE = new Map<string, 'manual' | 'automatic'>([
  ['M', 'manual'],
  ['A', 'automatic'],
]);

const STATUS = new Map<string, 'active' | 'void'>([
  ['A', 'active'],
  ['V', 'void'],
]);

const NAVIGATION_STATUS = new Map<string, NavigationStatus>([
  ['S', 'safe'],
  ['C', 'caution'],
  ['U', 'unsafe'],
  ['V', 'not valid'],
]);

// Only A and D stand for an active and reliable fix.
const FAA_MODE = new Map<string, FAAMode>([
  ['A', 'autonomous'],
  ['D', 'differential'],
  ['E', 'estimated'], // dead reckoning
  ['M', 'manual input'],
  ['S', 'simulated'],
  ['N', 'not valid'],
  ['P', 'precise'],
  ['R', 'rtk'],
  ['F', 'rtk-float'],
]);

/** Looks up a one-letter code; blank fields are null, unknown codes throw. */
function decodeLetter<T>(name: string, table: ReadonlyMap<string, T>, code: string): T | null {
  if (code === '') return null;

  const value = table.get(code);

  if (value === undefined) {
    throw new Error(`INVALID ${name}: ${code}`);
  }
  return value;
}

/** Looks up a numeric code; blank fields are null, unknown codes throw. */
function decodeDigit<T>(name: string, table: ReadonlyArray<T | undefined>, code: string): T | null {
  if (code === '') return null;

  const value = table[parseInt(code, 10)];

  if (value === undefined) {
    throw new Error(`INVALID ${name}: ${code}`);
  }
  return value;
}

function parseSystemId(systemId: number): string {
  return SYSTEM_NAMES[systemId] ?? 'unknown';
}

/** GNSS system from the talker ID of a sentence ("$GPGSV..." -> "GPS"). */
function parseSystem(sentence: string): string {
  const talker = sentence.slice(1, 3);

  switch (talker) {
    case 'GP':
      return 'GPS';
    case 'GQ':
    case 'QZ':
      return 'QZSS';
    case 'GL':
      return 'GLONASS';
    case 'GA':
      return 'Galileo';
    case 'BD':
    case 'GB':
      return 'BeiDou';
    default:
      return talker;
  }
}

/* ------------------------------------------------------------------------ */
/* Numbers                                                                   */
/* ------------------------------------------------------------------------ */

/** Value of the two decimal digits at the given position, NaN for anything else. */
function twoDigits(text: string, at: number): number {
  const high = text.charCodeAt(at) - CHAR_0;
  const low = text.charCodeAt(at + 1) - CHAR_0;

  if (high >= 0 && high <= 9 && low >= 0 && low <= 9) {
    return high * 10 + low;
  }
  return NaN;
}

/** Value of a hex digit character code, or -1. */
function hexDigit(code: number): number {
  if (code >= CHAR_0 && code <= CHAR_9) {
    return code - CHAR_0;
  }

  // Setting bit 5 maps 'A'-'F' to 'a'-'f'
  const lower = code | 0x20;

  if (lower >= CHAR_A && lower <= CHAR_F) {
    return lower - CHAR_A + 10;
  }
  return -1;
}

/** Value of exactly two hex digits, or -1. */
function parseHexByte(text: string): number {
  if (text.length !== 2) return -1;

  const high = hexDigit(text.charCodeAt(0));
  const low = hexDigit(text.charCodeAt(1));

  return high === -1 || low === -1 ? -1 : high * 16 + low;
}

/** Number of a field; blank fields are null. */
function parseNumber(num: string | undefined): number | null {
  if (num === '' || num === undefined) return null;

  const value = parseFloat(num);

  // parseFloat() skips leading blanks, so only a NaN can be a field of blanks.
  if (Number.isNaN(value) && num.trim() === '') return null;

  return value;
}

/** Speed in km/h from knots. */
function parseKnots(knots: string): number | null {
  const value = parseNumber(knots);

  return value === null ? null : value * KNOTS_TO_KMH;
}

/** Distance in meters, the only unit NMEA uses for it. */
function parseDist(num: string, unit: string): number | null {
  if (unit !== 'M' && unit !== '') {
    throw new Error('Unknown unit: ' + unit);
  }
  return parseNumber(num);
}

/* ------------------------------------------------------------------------ */
/* Time and position                                                         */
/* ------------------------------------------------------------------------ */

/**
 * Parses hhmmss(.sss) with an optional ddmmyy or ddmmyyyy date.
 * Without a date, the current UTC day is used.
 */
function parseTime(time: string | undefined, date = ''): Date | null {
  if (!time) return null;

  const hours = twoDigits(time, 0);
  const minutes = twoDigits(time, 2);
  const seconds = twoDigits(time, 4);

  // Fractions of any length: .5 -> 500 ms, .25 -> 250 ms, .1234 -> 123 ms
  const dot = time.indexOf('.');
  const millis = dot === -1 ? 0 : +(time.slice(dot + 1) + '00').slice(0, 3);

  const timeOfDay = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;

  if (!date) {
    return new Date(startOfDay(Date.now()) + timeOfDay);
  }

  const day = twoDigits(date, 0);
  const month = twoDigits(date, 2) - 1;
  let year = twoDigits(date, 4);

  if (date.length === 8) {
    year = year * 100 + twoDigits(date, 6);
  } else {
    year += year < 73 ? 2000 : 1900;
  }

  return new Date(Date.UTC(year, month, day) + timeOfDay);
}

/** UTC midnight before a timestamp in ms, also for timestamps before 1970. */
function startOfDay(timestamp: number): number {
  return timestamp - (((timestamp % DAY) + DAY) % DAY);
}

/**
 * Parses NMEA coordinates: latitude DDMM.mmmm, longitude DDDMM.mmmm.
 * The minutes always take the two digits before the decimal point,
 * so receivers that drop leading zeros are understood as well.
 */
function parseCoord(coord: string, dir: string): number | null {
  if (coord === '') return null;

  const dot = coord.indexOf('.');
  const split = Math.max(0, (dot === -1 ? coord.length : dot) - 2);

  const degrees = split === 0 ? 0 : parseFloat(coord.slice(0, split));
  const minutes = parseFloat(coord.slice(split));
  const sign = dir === 'S' || dir === 'W' ? -1 : 1;

  return sign * (degrees + minutes / 60);
}

/** Magnetic variation in degrees, west negative. */
function parseVariation(variation: string, dir: string): number | null {
  if (variation === '' || dir === '') return null;

  return parseFloat(variation) * (dir === 'W' ? -1 : 1);
}

/** Local zone offset in minutes; the minutes take the sign of the hours, including "-00". */
function parseZoneOffset(hours: string, minutes: string): number | null {
  if (hours === '' || minutes === '') return null;

  const magnitude = Math.abs(parseInt(hours, 10)) * 60 + parseInt(minutes, 10);

  return hours.trim().startsWith('-') ? -magnitude : magnitude;
}

/* ------------------------------------------------------------------------ */
/* Text                                                                      */
/* ------------------------------------------------------------------------ */

/**
 * Decodes TXT caret escapes (^HH for a hex byte, ^^ for a caret) and rejects invalid characters.
 * Spec: NMEA0183-2 §5.1.3 (escapes) and §6.1 Table 1 (invalid characters).
 */
function decodeText(text: string): string {
  const invalid = INVALID_TEXT_CHARACTER.exec(text);

  if (invalid !== null) {
    throw new Error(`Message may not contain invalid character '${invalid[0]}'`);
  }

  let output = '';
  let index = 0;

  while (index < text.length) {
    const char = text[index];

    if (char !== '^') {
      output += char;
      index += 1;
      continue;
    }

    const byte = parseHexByte(text.slice(index + 1, index + 3));

    if (text[index + 1] === '^') {
      output += '^';
      index += 2;
    } else if (byte !== -1) {
      output += String.fromCharCode(byte);
      index += 3;
    } else {
      // Unknown escapes are kept literally.
      output += '^';
      index += 1;
    }
  }
  return output;
}

/* ------------------------------------------------------------------------ */
/* Sentence parsers                                                          */
/*                                                                           */
/* Every parser gets the full line and its fields: fields[0] is the          */
/* sentence type, the last field is the checksum.                            */
/* ------------------------------------------------------------------------ */

const parsers: ParserRegistry = {

  // Global Positioning System Fix Data
  GGA(str, gga) {
    if (gga.length !== 16 && gga.length !== 14) {
      throw new Error('Invalid GGA length: ' + str);
    }

    /*
     11
     1         2       3 4        5 6 7  8   9  10 |  12 13  14  15
     |         |       | |        | | |  |   |   | |   | |   |   |
     $--GGA,hhmmss.ss,llll.ll,a,yyyyy.yy,a,x,xx,x.x,x.x,M,x.x,M,x.x,xxxx*hh

     1) Time (UTC)
     2) Latitude
     3) N or S (North or South)
     4) Longitude
     5) E or W (East or West)
     6) GPS Quality Indicator,
        0 = Invalid, 1 = Valid SPS, 2 = Valid DGPS, 3 = Valid PPS
     7) Number of satellites in use, 00 - 12
     8) Horizontal Dilution of precision, lower is better
     9) Antenna Altitude above/below mean-sea-level (geoid)
     10) Units of antenna altitude, meters
     11) Geoidal separation, the difference between the WGS-84 earth
         ellipsoid and mean-sea-level (geoid), '-' means mean-sea-level below ellipsoid
     12) Units of geoidal separation, meters
     13) Age of differential GPS data, time in seconds since last SC104
         type 1 or 9 update, null field when DGPS is not used
     14) Differential reference station ID, 0000-1023
     15) Checksum

     Some receivers omit fields 13 and 14 entirely.
     */

    const hasDifferential = gga.length === 16;

    return {
      time: parseTime(gga[1]),
      lat: parseCoord(gga[2], gga[3]),
      lon: parseCoord(gga[4], gga[5]),
      alt: parseDist(gga[9], gga[10]),
      quality: decodeDigit('GGA FIX', GGA_QUALITY, gga[6]),
      satellites: parseNumber(gga[7]),
      hdop: parseNumber(gga[8]),
      geoidal: parseDist(gga[11], gga[12]),
      age: hasDifferential ? parseNumber(gga[13]) : null,
      stationID: hasDifferential ? parseNumber(gga[14]) : null,
    };
  },

  // GPS DOP and active satellites
  GSA(str, gsa) {
    if (gsa.length !== 19 && gsa.length !== 20) {
      throw new Error('Invalid GSA length: ' + str);
    }

    /*
     eg1. $GPGSA,A,3,,,,,,16,18,,22,24,,,3.6,2.1,2.2*3C
     eg2. $GPGSA,A,3,19,28,14,18,27,22,31,39,,,,,1.7,1.0,1.3*35

     1    = Mode:
            M=Manual, forced to operate in 2D or 3D
            A=Automatic, 3D/2D
     2    = Mode:
            1=Fix not available
            2=2D
            3=3D
     3-14 = PRNs of Satellite Vehicles (SVs) used in position fix (null for unused fields)
     15   = PDOP
     16   = HDOP
     17   = VDOP
     (18) = systemID NMEA 4.10
     18   = Checksum
     */

    const satellites: number[] = [];

    for (let index = 3; index < 15; index++) {
      if (gsa[index] !== '') {
        satellites.push(parseInt(gsa[index], 10));
      }
    }

    const systemId = gsa.length === 20 ? parseNumber(gsa[18]) : null;

    return {
      mode: decodeLetter('GSA MODE', GSA_MODE, gsa[1]),
      fix: decodeDigit('GSA FIX', GSA_FIX, gsa[2]),
      satellites,
      pdop: parseNumber(gsa[15]),
      hdop: parseNumber(gsa[16]),
      vdop: parseNumber(gsa[17]),
      systemId,
      system: systemId !== null ? parseSystemId(systemId) : parseSystem(str),
    };
  },

  // Recommended Minimum data for GPS
  RMC(str, rmc) {
    if (rmc.length !== 13 && rmc.length !== 14 && rmc.length !== 15) {
      throw new Error('Invalid RMC length: ' + str);
    }

    /*
     $GPRMC,hhmmss.ss,A,llll.ll,a,yyyyy.yy,a,x.x,x.x,ddmmyy,x.x,a*hh

     1    = UTC of position fix
     2    = Data status (A-ok, V-invalid)
     3    = Latitude of fix
     4    = N or S
     5    = Longitude of fix
     6    = E or W
     7    = Speed over ground in knots
     8    = Track made good in degrees True
     9    = UT date
     10   = Magnetic variation degrees (easterly variation subtracts from true course)
     11   = E or W
     (12) = NMEA 2.3 introduced FAA mode indicator
            (A=Autonomous, D=Differential, E=Estimated, N=Data not valid)
     (13) = NMEA 4.10 introduced nav status
     12   = Checksum
     */

    return {
      time: parseTime(rmc[1], rmc[9]),
      status: decodeLetter('RMC/GLL STATUS', STATUS, rmc[2]),
      lat: parseCoord(rmc[3], rmc[4]),
      lon: parseCoord(rmc[5], rmc[6]),
      speed: parseKnots(rmc[7]),
      track: parseNumber(rmc[8]), // heading (true)
      variation: parseVariation(rmc[10], rmc[11]),
      faa: rmc.length > 13 ? decodeLetter('FAA MODE', FAA_MODE, rmc[12]) : null,
      navStatus: rmc.length > 14 ? decodeLetter('NAVIGATION STATUS', NAVIGATION_STATUS, rmc[13]) : null,
    };
  },

  // Track info
  VTG(str, vtg) {
    if (vtg.length !== 10 && vtg.length !== 11) {
      throw new Error('Invalid VTG length: ' + str);
    }

    /*
     ------------------------------------------------------------------------------
     1  2  3  4  5  6  7  8 9   10
     |  |  |  |  |  |  |  | |   |
     $--VTG,x.x,T,x.x,M,x.x,N,x.x,K,m,*hh<CR><LF>
     ------------------------------------------------------------------------------

     1    = Track made good (degrees true)
     2    = Fixed text 'T' indicates that track made good is relative to true north
     3    = optional: Track made good (degrees magnetic)
     4    = optional: M: track made good is relative to magnetic north
     5    = Speed over ground in knots
     6    = Fixed text 'N' indicates that speed over ground in in knots
     7    = Speed over ground in kilometers/hour
     8    = Fixed text 'K' indicates that speed over ground is in kilometers/hour
     (9)  = FAA mode indicator (NMEA 2.3 and later)
     9/10 = Checksum
     */

    // Empty VTG, sent by some receivers without a fix
    if (vtg[2] === '' && vtg[8] === '' && vtg[6] === '') {
      return {
        track: null,
        trackMagnetic: null,
        speed: null,
        faa: null,
      };
    }

    if (vtg[2] !== 'T') {
      throw new Error('Invalid VTG track mode: ' + str);
    }

    if (vtg[8] !== 'K' || vtg[6] !== 'N') {
      throw new Error('Invalid VTG speed tag: ' + str);
    }

    return {
      track: parseNumber(vtg[1]), // true heading
      trackMagnetic: parseNumber(vtg[3]),
      speed: parseKnots(vtg[5]),
      faa: vtg.length === 11 ? decodeLetter('FAA MODE', FAA_MODE, vtg[9]) : null,
    };
  },

  // Satellites in view
  GSV(str, gsv) {
    // Header (type + 3 fields) and checksum, plus 4 fields per satellite:
    // length % 4 === 1 is the classic layout, === 2 adds the NMEA 4.10 signal ID.
    if (gsv.length % 4 === 0) {
      throw new Error('Invalid GSV length: ' + str);
    }

    /*
     $GPGSV,1,1,13,02,02,213,,03,-3,000,,11,00,121,,14,13,172,05*67

     1    = Total number of messages of this type in this cycle
     2    = Message number
     3    = Total number of SVs in view
     repeat [
       4    = SV PRN number
       5    = Elevation in degrees, 90 maximum
       6    = Azimuth, degrees from true north, 000 to 359
       7    = SNR (signal to noise ratio), 00-99 dB (null when not tracking, higher is better)
     ]
     N+1  = signalID NMEA 4.10
     N+2  = Checksum

     To plot satellites on a radar chart with north on top, map the elevation
     linearly from 0°..90° to radius..0:

       x = centerX + cos(azimuth - 90) * (1 - elevation / 90) * radius
       y = centerY + sin(azimuth - 90) * (1 - elevation / 90) * radius
     */

    const talker = str.slice(1, 3);
    const system = parseSystem(str);
    const satellites: Satellite[] = [];

    for (let index = 4; index < gsv.length - 3; index += 4) {
      const prn = parseNumber(gsv[index]);
      const snr = parseNumber(gsv[index + 3]);

      let status: Satellite['status'] = null;

      if (prn !== null) {
        status = snr !== null ? 'tracking' : 'in view';
      }

      satellites.push({
        prn,
        elevation: parseNumber(gsv[index + 1]),
        azimuth: parseNumber(gsv[index + 2]),
        snr,
        status,
        system,
        key: talker + prn,
      });
    }

    return {
      msgNumber: parseNumber(gsv[2]),
      msgsTotal: parseNumber(gsv[1]),
      satsInView: parseNumber(gsv[3]),
      satellites,
      signalId: gsv.length % 4 === 2 ? parseNumber(gsv[gsv.length - 2]) : null, // NMEA 4.10
      system,
    };
  },

  // Geographic Position - Latitude/Longitude
  GLL(str, gll) {
    if (gll.length !== 9 && gll.length !== 8) {
      throw new Error('Invalid GLL length: ' + str);
    }

    /*
     ------------------------------------------------------------------------------
     1       2 3        4 5         6 7   8
     |       | |        | |         | |   |
     $--GLL,llll.ll,a,yyyyy.yy,a,hhmmss.ss,a,m,*hh<CR><LF>
     ------------------------------------------------------------------------------

     1. Latitude
     2. N or S (North or South)
     3. Longitude
     4. E or W (East or West)
     5. Universal Time Coordinated (UTC)
     6. Status A - Data Valid, V - Data Invalid
     7. FAA mode indicator (NMEA 2.3 and later)
     8. Checksum
     */

    return {
      time: parseTime(gll[5]),
      status: decodeLetter('RMC/GLL STATUS', STATUS, gll[6]),
      lat: parseCoord(gll[1], gll[2]),
      lon: parseCoord(gll[3], gll[4]),
      faa: gll.length === 9 ? decodeLetter('FAA MODE', FAA_MODE, gll[7]) : null,
    };
  },

  // UTC Date / Time and Local Time Zone Offset
  ZDA(str, zda) {
    if (zda.length !== 8) {
      throw new Error('Invalid ZDA length: ' + str);
    }

    /*
     1    = hhmmss.ss = UTC
     2    = xx = Day, 01 to 31
     3    = xx = Month, 01 to 12
     4    = xxxx = Year
     5    = xx = Local zone description, 00 to +/- 13 hours
     6    = xx = Local zone minutes description (same sign as hours)
     7    = Checksum
     */

    return {
      time: parseTime(zda[1], zda[2] + zda[3] + zda[4]),
      offsetMin: parseZoneOffset(zda[5], zda[6]),
    };
  },

  // Pseudorange Noise Statistics
  GST(str, gst) {
    if (gst.length !== 10) {
      throw new Error('Invalid GST length: ' + str);
    }

    /*
     1    = Time (UTC)
     2    = RMS value of the pseudorange residuals; includes carrier phase residuals
            during periods of RTK (float) and RTK (fixed) processing
     3    = Error ellipse semi-major axis 1 sigma error, in meters
     4    = Error ellipse semi-minor axis 1 sigma error, in meters
     5    = Error ellipse orientation, degrees from true north
     6    = Latitude 1 sigma error, in meters
     7    = Longitude 1 sigma error, in meters
     8    = Height 1 sigma error, in meters
     9    = Checksum
     */

    return {
      time: parseTime(gst[1]),
      rms: parseNumber(gst[2]),
      ellipseMajor: parseNumber(gst[3]),
      ellipseMinor: parseNumber(gst[4]),
      ellipseOrientation: parseNumber(gst[5]),
      latitudeError: parseNumber(gst[6]),
      longitudeError: parseNumber(gst[7]),
      heightError: parseNumber(gst[8]),
    };
  },

  // Heading relative to True North
  HDT(str, hdt) {
    if (hdt.length !== 4) {
      throw new Error('Invalid HDT length: ' + str);
    }

    /*
     ------------------------------------------------------------------------------
     1      2  3
     |      |  |
     $--HDT,hhh.hhh,T*XX<CR><LF>
     ------------------------------------------------------------------------------

     1. Heading in degrees
     2. T: indicates heading relative to True North
     3. Checksum
     */

    return {
      heading: parseNumber(hdt[1]),
      trueNorth: hdt[2] === 'T',
    };
  },

  // GNSS Range Residuals
  GRS(str, grs) {
    if (grs.length !== 16 && grs.length !== 18) {
      throw new Error('Invalid GRS length: ' + str);
    }

    /*
     1    = UTC time of the associated GGA/GNS fix
     2    = Mode: 0 = residuals used to calculate the position, 1 = recomputed afterwards
     3-14 = Range residuals in meters, in the order of the satellites in GSA
     (15) = systemID NMEA 4.10
     (16) = signalID NMEA 4.10
     */

    const res: number[] = [];

    for (let index = 3; index <= 14; index++) {
      const residual = parseNumber(grs[index]);

      if (residual !== null) {
        res.push(residual);
      }
    }

    const extended = grs.length === 18;

    return {
      time: parseTime(grs[1]),
      mode: parseNumber(grs[2]),
      res,
      systemId: extended ? parseNumber(grs[15]) : null,
      signalId: extended ? parseNumber(grs[16]) : null,
    };
  },

  // GNSS Satellite Fault Detection
  GBS(str, gbs) {
    if (gbs.length !== 10 && gbs.length !== 12) {
      throw new Error('Invalid GBS length: ' + str);
    }

    /*
     0      1   2   3   4   5   6   7   8
     |      |   |   |   |   |   |   |   |
     $--GBS,hhmmss.ss,x.x,x.x,x.x,x.x,x.x,x.x,x.x*hh<CR><LF>

     1. UTC time of the GGA or GNS fix associated with this sentence
     2. Expected error in latitude (meters)
     3. Expected error in longitude (meters)
     4. Expected error in altitude (meters)
     5. PRN (id) of most likely failed satellite
     6. Probability of missed detection for most likely failed satellite
     7. Estimate of bias in meters on most likely failed satellite
     8. Standard deviation of bias estimate
     --
     9. systemID (NMEA 4.10)
     10. signalID (NMEA 4.10)
     */

    const extended = gbs.length === 12;

    return {
      time: parseTime(gbs[1]),
      errLat: parseNumber(gbs[2]),
      errLon: parseNumber(gbs[3]),
      errAlt: parseNumber(gbs[4]),
      failedSat: parseNumber(gbs[5]),
      probFailedSat: parseNumber(gbs[6]),
      biasFailedSat: parseNumber(gbs[7]),
      stdFailedSat: parseNumber(gbs[8]),
      systemId: extended ? parseNumber(gbs[9]) : null,
      signalId: extended ? parseNumber(gbs[10]) : null,
    };
  },

  // GNSS Fix Data
  GNS(str, gns) {
    if (gns.length !== 14 && gns.length !== 15) {
      throw new Error('Invalid GNS length: ' + str);
    }

    /*
     1    = UTC time
     2-5  = Latitude, N/S, longitude, E/W
     6    = Mode indicator, one character per GNSS system (GPS, GLONASS, Galileo, ...)
     7    = Number of satellites in use
     8    = HDOP
     9    = Altitude above mean sea level, meters
     10   = Geoidal separation, meters
     11   = Age of differential data
     12   = Differential reference station ID
     (13) = Navigational status NMEA 4.10
     */

    return {
      time: parseTime(gns[1]),
      lat: parseCoord(gns[2], gns[3]),
      lon: parseCoord(gns[4], gns[5]),
      mode: gns[6],
      satsUsed: parseNumber(gns[7]),
      hdop: parseNumber(gns[8]),
      alt: parseNumber(gns[9]),
      sep: parseNumber(gns[10]),
      diffAge: parseNumber(gns[11]),
      diffStation: parseNumber(gns[12]),
      navStatus: gns.length === 15 ? decodeLetter('NAVIGATION STATUS', NAVIGATION_STATUS, gns[13]) : null,
    };
  },

  // Text Transmission, NMEA0183-2 §6.3 ($--TXT,xx,xx,xx,c...c*hh)
  TXT(str, txt) {
    // ['TXT', total, index, id, payload, checksum]
    if (txt.length !== 6) {
      throw new Error('Invalid TXT length: ' + str);
    }

    const total = parseInt(txt[1], 10);
    const index = parseInt(txt[2], 10);
    const id = parseInt(txt[3], 10);
    const rawPart = txt[4];

    if (!(total >= 1 && total <= 99)) {
      throw new Error('Invalid TXT total: ' + txt[1]);
    }

    if (!(index >= 1 && index <= total)) {
      throw new Error('Invalid TXT index: ' + txt[2]);
    }

    if (!(id >= 0 && id <= 99)) {
      throw new Error('Invalid TXT id: ' + txt[3]);
    }

    if (rawPart.length > 61) {
      throw new Error('Invalid TXT message length: ' + rawPart.length);
    }

    const part = decodeText(rawPart);

    if (part === '') {
      throw new Error('Invalid empty TXT message');
    }

    // Single-part messages are complete right away; GPS#update() assembles multipart ones.
    const single = total === 1;

    return {
      total,
      index,
      id,
      part,
      message: single ? part : null,
      completed: single,
      rawMessages: single ? [part] : [],
      system: parseSystem(str),
    };
  },
};

// Without a prototype, a lookup finds real sentence types only, never "toString" or "__proto__".
Object.setPrototypeOf(parsers, null);

/* ------------------------------------------------------------------------ */
/* GPS                                                                       */
/* ------------------------------------------------------------------------ */

export class GPS {
  readonly events: Record<string, StoredGPSListener[]> = Object.create(null);
  readonly state: InternalGPSState = { errors: 0, processed: 0, txtBuffer: {} };
  private readonly satellites = new Map<string, SatelliteEntry>();
  private readonly activeSatellites = new Map<number | string, number[]>();
  private partialBuffer = '';

  static readonly parsers: ParserRegistry = parsers;

  /**
   * Parses one NMEA sentence without touching any receiver state.
   *
   * Returns false for unsupported or malformed lines. A recognized sentence
   * with a wrong checksum comes back with valid: false.
   */
  static Parse(line: string): false | NMEA {
    if (typeof line !== 'string' || line.length < 6 || line.charCodeAt(0) !== DOLLAR) return false;

    const star = line.indexOf('*', 1);
    const comma = line.indexOf(',', 1);

    if (star === -1 || comma === -1 || comma > star) return false;

    const checksumText = line.slice(star + 1).trim();
    const expected = parseHexByte(checksumText);

    if (expected === -1) return false;

    // "$GPGGA," -> "GGA"
    const type = line.slice(3, comma) as keyof NMEAByType;
    const parser = GPS.parsers[type] as Parser | undefined;

    if (parser === undefined) return false;

    // The checksum is the XOR of every character between '$' and '*'.
    // The header is folded in first, then fields are split while the rest is folded in.
    let checksum = 0;

    for (let index = 1; index <= comma; index++) {
      checksum ^= line.charCodeAt(index);
    }

    const fields: string[] = [type];
    let start = comma + 1;

    for (let index = start; index < star; index++) {
      const code = line.charCodeAt(index);

      checksum ^= code;

      if (code === COMMA) {
        fields.push(line.slice(start, index));
        start = index + 1;
      }
    }

    fields.push(line.slice(start, star));
    fields.push(checksumText);

    const valid = checksum === expected;

    let payload: SentencePayload<NMEA>;

    try {
      payload = parser(line, fields);
    } catch (error) {
      // A line that arrived corrupted may break any field; only a correctly
      // transmitted sentence is worth an exception.
      if (!valid) return false;

      throw error;
    }

    const record = payload as NMEA;

    record.raw = line;
    record.valid = valid;
    record.type = type;

    return record;
  }

  /**
   * Returns the two-digit hex checksum of a sentence, e.g. to send commands to a receiver:
   *
   *   const command = '$PMTK220,1000';
   *   port.write(`${command}*${GPS.Checksum(command)}\r\n`);
   *
   * A leading '$' or '!' and anything from '*' on are ignored.
   */
  static Checksum(sentence: string): string {
    const first = sentence[0] === '$' || sentence[0] === '!' ? 1 : 0;
    const star = sentence.indexOf('*');
    const end = star === -1 ? sentence.length : star;

    let checksum = 0;

    for (let index = first; index < end; index++) {
      checksum ^= sentence.charCodeAt(index);
    }

    return (checksum < 16 ? '0' : '') + checksum.toString(16).toUpperCase();
  }

  /** Initial heading (N=0, E=90, S=180, W=270) in degrees from point 1 to point 2. */
  static Heading(latFrom: number, lonFrom: number, latTo: number, lonTo: number): number {
    const longitudeDelta = (lonTo - lonFrom) * D2R;
    const latitudeFrom = latFrom * D2R;
    const latitudeTo = latTo * D2R;

    const east = Math.sin(longitudeDelta) * Math.cos(latitudeTo);
    const north = Math.cos(latitudeFrom) * Math.sin(latitudeTo)
      - Math.sin(latitudeFrom) * Math.cos(latitudeTo) * Math.cos(longitudeDelta);

    const heading = Math.atan2(east, north) / D2R;

    return (heading + 360) % 360;
  }

  /**
   * Great-circle distance in kilometers.
   *
   * Haversine formula, R.W. Sinnott, "Virtues of the Haversine",
   * Sky and Telescope, vol. 68, no. 2, 1984, p. 159.
   * The Earth is not an exact sphere, so the model error may reach about 0.5%.
   */
  static Distance(latFrom: number, lonFrom: number, latTo: number, lonTo: number): number {
    const halfLatitudeDelta = (latTo - latFrom) * D2R * 0.5;
    const halfLongitudeDelta = (lonTo - lonFrom) * D2R * 0.5;
    const latitudeFrom = latFrom * D2R;
    const latitudeTo = latTo * D2R;

    const latitudeTerm = Math.sin(halfLatitudeDelta);
    const longitudeTerm = Math.sin(halfLongitudeDelta);

    const haversine = latitudeTerm * latitudeTerm
      + Math.cos(latitudeFrom) * Math.cos(latitudeTo) * longitudeTerm * longitudeTerm;

    return EARTH_RADIUS * 2 * Math.asin(Math.sqrt(haversine));
  }

  /** Length of a path in kilometers. */
  static TotalDistance(path: readonly LatLon[]): number {
    let distance = 0;

    for (let index = 1; index < path.length; index++) {
      const previous = path[index - 1];
      const current = path[index];

      distance += GPS.Distance(previous.lat, previous.lon, current.lat, current.lon);
    }
    return distance;
  }

  /**
   * The point reached when travelling the given distance (km) along a great circle
   * with the given initial heading (degrees), the inverse of Heading() and Distance().
   */
  static Destination(lat: number, lon: number, heading: number, distance: number): LatLon {
    const angle = distance / EARTH_RADIUS;
    const bearing = heading * D2R;
    const latitude = lat * D2R;

    const sinLatitude = Math.sin(latitude) * Math.cos(angle)
      + Math.cos(latitude) * Math.sin(angle) * Math.cos(bearing);

    const latitudeTo = Math.asin(sinLatitude);
    const longitudeDelta = Math.atan2(
      Math.sin(bearing) * Math.sin(angle) * Math.cos(latitude),
      Math.cos(angle) - Math.sin(latitude) * sinLatitude,
    );

    // Normalize the longitude to [-180, 180).
    const longitude = ((lon + longitudeDelta / D2R + 540) % 360) - 180;

    return {
      lat: latitudeTo / D2R,
      lon: longitude,
    };
  }

  /**
   * Feeds one full NMEA line (starting with '$', without the line break).
   * Emits 'data' and the sentence type on success.
   *
   * Returns false for lines GPS.Parse() rejects. Sentences that fail to parse
   * despite a valid checksum throw; every failure is counted in state.errors.
   */
  update(line: string): boolean {
    const state = this.state;

    state.processed++;

    let record: false | NMEA;

    try {
      record = GPS.Parse(line);
    } catch (error) {
      state.errors++;
      throw error;
    }

    if (record === false) {
      state.errors++;
      return false;
    }

    if (record.valid) {
      if (record.type === 'TXT') {
        this.assembleTXT(record);
      }
      this.updateState(record);
    } else {
      state.errors++;
    }

    this.emit('data', record);
    this.emit(record.type, record);

    return true;
  }

  /**
   * Feeds streaming data, split at arbitrary points. Accepts "\r\n" and "\n" line breaks
   * and skips noise in front of a '$'.
   *
   * All complete lines are processed even if one of them throws; the first error is
   * re-thrown afterwards.
   */
  updatePartial(chunk: string): void {
    const buffer = chunk ? this.partialBuffer + chunk : this.partialBuffer;

    let start = 0;
    let failed = false;
    let failure: unknown;

    while (true) {
      const newline = buffer.indexOf('\n', start);

      if (newline === -1) break;

      const end = buffer.charCodeAt(newline - 1) === CR ? newline - 1 : newline;
      const dollar = buffer.lastIndexOf('$', end - 1);

      if (dollar >= start) {
        try {
          this.update(buffer.slice(dollar, end));
        } catch (error) {
          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }

      start = newline + 1;
    }

    // Without line breaks for this long, the input is not NMEA; drop it instead of growing forever.
    const pending = buffer.length - start;

    this.partialBuffer = pending > MAX_PENDING ? '' : buffer.slice(start);

    if (failed) {
      throw failure;
    }
  }

  /**
   * Subscribes to an event: 'data' for every sentence, or a sentence type such as 'GGA'.
   * Returns this, for chaining.
   */
  on(event: 'data', callback: GPSListener): this;
  on<T extends keyof NMEAByType>(event: T, callback: GPSListener<NMEAByType[T]>): this;
  on<T extends NMEA>(event: string, callback: GPSListener<T>): this {
    const listener = callback as unknown as StoredGPSListener;
    const listeners = this.events[event];

    // Copy on write: listeners added during emit() first run on the next sentence.
    this.events[event] = listeners === undefined ? [listener] : [...listeners, listener];

    return this;
  }

  /**
   * Subscribes to the next occurrence of an event only.
   * Returns this, for chaining.
   */
  once(event: 'data', callback: GPSListener): this;
  once<T extends keyof NMEAByType>(event: T, callback: GPSListener<NMEAByType[T]>): this;
  once<T extends NMEA>(event: string, callback: GPSListener<T>): this {
    const listener = callback as unknown as GPSListener<NMEA>;

    const wrapper: StoredGPSListener = data => {
      this.off(event as 'data', wrapper);
      listener.call(this, data);
    };

    // Lets off(event, callback) remove the wrapper as well.
    wrapper.listener = listener;

    return this.on(event as 'data', wrapper);
  }

  /**
   * Removes a listener. If callback is omitted, all listeners of the event are removed.
   * Returns this, for chaining.
   */
  off(event: 'data', callback?: GPSListener): this;
  off<T extends keyof NMEAByType>(event: T, callback?: GPSListener<NMEAByType[T]>): this;
  off<T extends NMEA>(event: string, callback?: GPSListener<T>): this {
    const listeners = this.events[event];

    if (listeners === undefined) return this;

    const target = callback as unknown as GPSListener<NMEA> | undefined;
    const remaining = target === undefined
      ? []
      : listeners.filter(listener => listener !== target && listener.listener !== target);

    // Copy on write: an emit() in progress still reaches every listener it started with.
    if (remaining.length === 0) {
      delete this.events[event];
    } else {
      this.events[event] = remaining;
    }
    return this;
  }

  /** Emits an event to all listeners. */
  emit(event: string, data: NMEA): void {
    const listeners = this.events[event];

    if (listeners === undefined) return;

    for (const listener of listeners) {
      listener.call(this, data);
    }
  }

  /** Merges a valid record into the state and keeps the short-term satellite caches fresh. */
  private updateState(data: NMEA): void {
    const state = this.state;

    switch (data.type) {
      case 'GGA':
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        state.alt = data.alt;
        state.geoidal = data.geoidal;
        state.hdop = data.hdop;
        state.quality = data.quality;
        state.satsUsed = data.satellites;
        break;

      case 'GNS':
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        state.alt = data.alt;
        state.geoidal = data.sep;
        state.hdop = data.hdop;
        state.satsUsed = data.satsUsed;
        break;

      case 'GLL':
        this.updateTime(data.time, false);
        state.lat = data.lat;
        state.lon = data.lon;
        break;

      case 'RMC':
        this.updateTime(data.time, true);
        state.lat = data.lat;
        state.lon = data.lon;
        this.updateMotion(data.speed, data.track);
        break;

      case 'VTG':
        this.updateMotion(data.speed, data.track);
        break;

      case 'ZDA':
        this.updateTime(data.time, true);
        break;

      case 'HDT':
        state.heading = data.heading;
        state.trueNorth = data.trueNorth;
        break;

      case 'GSA':
        // Multi-GNSS receivers send one GSA per system; collect the satellites of all of them.
        this.activeSatellites.set(data.systemId ?? data.system, data.satellites);
        state.satsActive = [...this.activeSatellites.values()].flat();
        state.fix = data.fix;
        state.hdop = data.hdop;
        state.pdop = data.pdop;
        state.vdop = data.vdop;
        break;

      case 'GSV':
        this.updateSatellites(data.satellites);
        break;
    }
  }

  /**
   * Sentences without a date (GGA, GLL, GNS) get the current UTC day from the parser.
   * In the state, they take the day of the previous time instead, rolling over at midnight,
   * so a replayed log or a receiver clock ahead of the system clock keeps a consistent date.
   */
  private updateTime(time: Date | null, dated: boolean): void {
    const state = this.state;
    const previous = state.time?.getTime();

    if (time === null || dated || previous === undefined || Number.isNaN(previous)) {
      state.time = time;
      return;
    }

    const timeOfDay = time.getTime() - startOfDay(time.getTime());

    let stamp = startOfDay(previous) + timeOfDay;

    // Half a day back means the day has passed midnight in between.
    if (stamp < previous - DAY / 2) {
      stamp += DAY;
    }

    state.time = new Date(stamp);
  }

  private updateMotion(speed: number | null, track: number | null): void {
    if (speed !== null) {
      this.state.speed = speed;
    }

    if (track !== null) {
      this.state.track = track;
    }
  }

  private updateSatellites(satellites: Satellite[]): void {
    const now = Date.now();

    for (const satellite of satellites) {
      this.satellites.set(satellite.key, { satellite, seenAt: now });
    }

    const visible: Satellite[] = [];

    for (const [key, entry] of this.satellites) {
      if (now - entry.seenAt < SATELLITE_TIMEOUT) {
        visible.push(entry.satellite);
      } else {
        this.satellites.delete(key);
      }
    }

    this.state.satsVisible = visible;
  }

  private assembleTXT(data: TXT): TXT {
    // Single-part messages were completed by the parser.
    if (data.total === 1) return data;

    const buffers = this.state.txtBuffer;
    const key = `${data.system}#${data.id}`;

    let buffer: TXTBuffer | undefined = buffers[key];

    // A different part count means a new message reuses the ID; drop the stale parts.
    if (buffer !== undefined && buffer.total !== data.total) {
      this.dropTXT(key);
      buffer = undefined;
    }

    if (buffer === undefined) {
      buffer = buffers[key] = {
        total: data.total,
        parts: new Array<string | null>(data.total).fill(null),
        received: 0,
        timer: null,
      };

      // Drop incomplete messages after a while to avoid leaks.
      const timer = setTimeout(() => {
        this.state.errors++;
        delete buffers[key];
      }, TXT_TIMEOUT);

      (timer as unknown as { unref?: () => void }).unref?.();
      buffer.timer = timer;
    }

    // The parser guarantees 1 <= index <= total.
    const partIndex = data.index - 1;

    if (buffer.parts[partIndex] === null) {
      buffer.received++;
    }
    buffer.parts[partIndex] = data.part;

    if (buffer.received === buffer.total) {
      this.dropTXT(key);
      data.message = buffer.parts.join('');
      data.completed = true;
      data.rawMessages = buffer.parts as string[];
    } else {
      data.message = null;
      data.completed = false;
      data.rawMessages = [];
    }
    return data;
  }

  private dropTXT(key: string): void {
    const buffer = this.state.txtBuffer[key];

    if (buffer.timer !== null) {
      clearTimeout(buffer.timer);
    }
    delete this.state.txtBuffer[key];
  }
}

export default GPS;
