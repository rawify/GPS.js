import GPS, { GPS as NamedGPS, type GGA, type LatLon, type NMEA } from 'gps';

const receiver = new GPS();
const namedReceiver = new NamedGPS();
const point: LatLon = { lat: 48, lon: 9 };
const parsed: false | NMEA = GPS.Parse('$GPZDA,201530.00,04,07,2002,00,00*60');

receiver.on('GGA', (fix: GGA) => {
  const latitude: number | null = fix.lat;
  void latitude;
});

const checksum: string = GPS.Checksum('$PMTK220,1000');
const destination: LatLon = GPS.Destination(48, 9, 90, 10);
const satsUsed: number | null | undefined = receiver.state.satsUsed;

receiver.once('HDT', record => {
  const heading: number | null = record.heading;
  void heading;
});

receiver.once('data', record => void record.raw);

void namedReceiver;
void checksum;
void destination;
void satsUsed;
void point;
void parsed;
