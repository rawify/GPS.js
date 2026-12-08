'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const GPS = require('gps');

// Appends a correct checksum, so test sentences can be written by hand.
function sentence(body) {
  return body + '*' + GPS.Checksum(body);
}

function close(actual, expected, epsilon = 1e-9) {
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);
}

describe('parser fixes', function () {

  it('does not read the checksum as DGPS age when GGA omits the DGPS fields', function () {
    const record = GPS.Parse('$GPGGA,033016,1227.2470,S,13050.8514,E,2,6,0.9,11.8,M,,M*4A');

    assert.equal(record.age, null);
    assert.equal(record.stationID, null);
  });

  it('splits coordinates at the minutes, also without leading zeros or direction', function () {
    const record = GPS.Parse(sentence('$GPGLL,807.5,,931.25,,225444,A'));

    close(record.lat, 8 + 7.5 / 60);
    close(record.lon, 9 + 31.25 / 60);
    close(GPS.Parse(sentence('$GPGLL,0.5,S,5.5,W,225444,A')).lon, -5.5 / 60);
  });

  it('keeps the sign of a "-00" ZDA hour offset', function () {
    assert.equal(GPS.Parse(sentence('$GPZDA,201530.00,04,07,2002,-00,30')).offsetMin, -30);
    assert.equal(GPS.Parse(sentence('$GPZDA,201530.00,04,07,2002,,')).offsetMin, null);
  });

  it('rejects ZDA sentences with missing fields instead of producing garbage', function () {
    assert.throws(() => GPS.Parse(sentence('$GPZDA,201530.00,04,07')), /Invalid ZDA length/);
  });

  it('parses fractional seconds of any length', function () {
    assert.equal(GPS.Parse(sentence('$GPZDA,201530.5,04,07,2002,00,00')).time.getUTCMilliseconds(), 500);
    assert.equal(GPS.Parse(sentence('$GPZDA,201530.25,04,07,2002,00,00')).time.getUTCMilliseconds(), 250);
    assert.equal(GPS.Parse(sentence('$GPZDA,201530.1239,04,07,2002,00,00')).time.getUTCMilliseconds(), 123);
  });

  it('returns null for a blank HDT heading', function () {
    assert.equal(GPS.Parse(sentence('$HEHDT,,T')).heading, null);
  });

  it('accepts GRS sentences before NMEA 4.10', function () {
    const record = GPS.Parse(sentence('$GPGRS,112423.00,1,-0.1,-0.4,5.6,,,,,,,,,'));

    assert.deepEqual(record.res, [-0.1, -0.4, 5.6]);
    assert.equal(record.systemId, null);
    assert.equal(record.signalId, null);
  });

  it('does not treat Object.prototype members as sentence types', function () {
    assert.equal(GPS.Parse(sentence('$GPtoString,1,2')), false);
    assert.equal(GPS.Parse(sentence('$GPconstructor,1,2')), false);
    assert.equal(GPS.Parse(sentence('$GP__proto__,1,2')), false);
  });

  it('returns false for corrupted lines instead of throwing', function () {
    assert.equal(GPS.Parse('$GPGSA,X,3,29,26,31,21,,,,,,,,,2.0,1.7,1.0*00'), false);
    assert.throws(
      () => GPS.Parse(sentence('$GPGSA,X,3,29,26,31,21,,,,,,,,,2.0,1.7,1.0')),
      /INVALID GSA MODE/,
    );
  });
});

describe('receiver', function () {

  it('counts errors of update() that throw', function () {
    const gps = new GPS();

    assert.throws(() => gps.update(sentence('$GPGSA,X,3,,,,,,,,,,,,,,,')));
    assert.equal(gps.state.errors, 1);
    assert.equal(gps.state.processed, 1);
  });

  it('processes every complete line of a chunk before re-throwing the first error', function () {
    const gps = new GPS();
    const types = [];

    gps.on('data', data => types.push(data.type));

    assert.throws(() => gps.updatePartial([
      sentence('$GPGSA,X,3,,,,,,,,,,,,,,,'),
      '$GPVTG,2.93,T,,M,2.28,N,4.2,K*66',
      '',
    ].join('\r\n')), /INVALID GSA MODE/);

    assert.deepEqual(types, ['VTG']);
    assert.equal(gps.state.errors, 1);
  });

  it('skips noise in front of a sentence', function () {
    const gps = new GPS();
    const types = [];

    gps.on('data', data => types.push(data.type));
    gps.updatePartial('\u0000µb$GPVTG,2.93,T,,M,2.28,N,4.2,K*66\n');

    assert.deepEqual(types, ['VTG']);
  });

  it('drops endless input without line breaks', function () {
    const gps = new GPS();
    const types = [];

    gps.on('data', data => types.push(data.type));
    gps.updatePartial('x'.repeat(70000));
    gps.updatePartial('$GPVTG,2.93,T,,M,2.28,N,4.2,K*66\n');

    assert.deepEqual(types, ['VTG']);
  });

  it('collects active satellites from GSA without a system ID', function () {
    const gps = new GPS();

    gps.update('$GPGSA,A,3,29,26,31,21,,,,,,,,,2.0,1.7,1.0*39');

    assert.deepEqual(gps.state.satsActive, [29, 26, 31, 21]);
  });

  it('collects active satellites of every GNSS system', function () {
    const gps = new GPS();

    gps.update(sentence('$GNGSA,A,3,01,02,,,,,,,,,,,1.5,0.8,1.3,1'));
    gps.update(sentence('$GNGSA,A,3,65,66,,,,,,,,,,,1.5,0.8,1.3,2'));
    gps.update(sentence('$GNGSA,A,3,03,,,,,,,,,,,,1.5,0.8,1.3,1'));

    assert.deepEqual(gps.state.satsActive, [3, 65, 66]);
  });

  it('keeps fix details from GGA and GNS in the state', function () {
    const gps = new GPS();

    gps.update('$GPGGA,234920.000,4832.3918,N,00903.5488,E,1,05,1.7,437.9,M,48.0,M,,0000*51');

    assert.equal(gps.state.hdop, 1.7);
    assert.equal(gps.state.geoidal, 48);
    assert.equal(gps.state.quality, 'fix');
    assert.equal(gps.state.satsUsed, 5);

    gps.update('$GNGNS,133216.00,4843.01093,N,00227.78866,E,ANNN,04,3.57,55.4,46.3,,,V*29');

    assert.equal(gps.state.alt, 55.4);
    assert.equal(gps.state.geoidal, 46.3);
    assert.equal(gps.state.satsUsed, 4);
  });

  it('dates time-only sentences with the day of the last RMC, across midnight', function () {
    const gps = new GPS();

    gps.update('$GPRMC,234919.000,A,4832.3914,N,00903.5500,E,2.28,2.93,260116,,*0D');
    gps.update('$GPGGA,234920.000,4832.3918,N,00903.5488,E,1,05,1.7,437.9,M,48.0,M,,0000*51');

    assert.equal(gps.state.time.toISOString(), '2016-01-26T23:49:20.000Z');

    gps.update(sentence('$GPGGA,000001.000,4832.3918,N,00903.5488,E,1,05,1.7,437.9,M,48.0,M,,0000'));

    assert.equal(gps.state.time.toISOString(), '2016-01-27T00:00:01.000Z');
  });

  it('starts over when a TXT id is reused with a different part count', function () {
    const gps = new GPS();
    const messages = [];

    gps.on('TXT', data => messages.push(data.message));

    gps.update(sentence('$GNTXT,03,01,07,old'));
    gps.update(sentence('$GNTXT,02,01,07,new '));
    gps.update(sentence('$GNTXT,02,02,07,message'));

    assert.deepEqual(messages, [null, null, 'new message']);
    assert.deepEqual(Object.keys(gps.state.txtBuffer), []);
  });
});

describe('events', function () {
  const line = '$GPVTG,2.93,T,,M,2.28,N,4.2,K*66';

  it('reaches every listener when one of them unsubscribes during emit', function () {
    const gps = new GPS();
    const calls = [];
    const first = () => {
      calls.push('first');
      gps.off('VTG', first);
    };

    gps.on('VTG', first);
    gps.on('VTG', () => calls.push('second'));
    gps.update(line);
    gps.update(line);

    assert.deepEqual(calls, ['first', 'second', 'second']);
  });

  it('does not call listeners added during the same emit', function () {
    const gps = new GPS();
    const calls = [];

    gps.on('VTG', () => {
      calls.push('outer');
      gps.on('VTG', () => calls.push('inner'));
    });
    gps.update(line);

    assert.deepEqual(calls, ['outer']);
  });

  it('calls once() listeners a single time and lets off() remove them', function () {
    const gps = new GPS();
    const calls = [];
    const removed = () => calls.push('removed');

    gps.once('VTG', data => calls.push(data.type));
    gps.once('VTG', removed);
    gps.off('VTG', removed);
    gps.update(line);
    gps.update(line);

    assert.deepEqual(calls, ['VTG']);
    assert.equal(gps.events.VTG, undefined);
  });
});

describe('helpers', function () {

  it('computes checksums for sentences with and without delimiters', function () {
    assert.equal(GPS.Checksum('$GPVTG,2.93,T,,M,2.28,N,4.2,K'), '66');
    assert.equal(GPS.Checksum('GPVTG,2.93,T,,M,2.28,N,4.2,K'), '66');
    assert.equal(GPS.Checksum('$GPVTG,2.93,T,,M,2.28,N,4.2,K*00'), '66');
    assert.equal(GPS.Checksum('$PMTK220,1000'), '1F');
    assert.equal(GPS.Checksum('$'), '00');
  });

  it('inverts Heading() and Distance() with Destination()', function () {
    const from = { lat: 48.8566, lon: 2.3522 };
    const to = { lat: 51.5074, lon: -0.1278 };

    const heading = GPS.Heading(from.lat, from.lon, to.lat, to.lon);
    const distance = GPS.Distance(from.lat, from.lon, to.lat, to.lon);
    const destination = GPS.Destination(from.lat, from.lon, heading, distance);

    close(destination.lat, to.lat);
    close(destination.lon, to.lon);
  });

  it('normalizes Destination() longitudes across the antimeridian', function () {
    const destination = GPS.Destination(0, 179, 90, GPS.Distance(0, 0, 0, 2));

    close(destination.lat, 0);
    close(destination.lon, -179);
  });

  it('measures an empty or single-point path as zero', function () {
    assert.equal(GPS.TotalDistance([]), 0);
    assert.equal(GPS.TotalDistance([{ lat: 1, lon: 2 }]), 0);
  });
});
