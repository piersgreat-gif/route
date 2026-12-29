# Route

A free navigation app for Android, built on open maps and open data. It never makes up data: when a source has no answer, it says so.

Get the app: https://getroute.pages.dev

This is an early version. Follow the signs and the road, not just the screen.

## What it does
- Driving, walking and cycling directions, with spoken turns, lanes, speed limits and rerouting
- Bus, train, tram and ferry journeys and next departures
- Offline maps, speed camera warnings, shared road reports, live arrival sharing and live flights

## Run it
You need Node.js. There's nothing to install and no build step.

    node serve.mjs

Then open http://localhost:5173.

## Tests

    node --test test/*.test.mjs server/*.test.mjs

## Build the Android app
Run `android/build.ps1` with `JAVA_HOME` and `ANDROID_HOME` set. The first run makes your own signing keys in `android/keys`. Keep them private.

If you release your own version, change its name, package name, website address and update key first, and run your own copy of the server.

## Folders
- `js`, `css`, `index.html`: the app
- `android`: the Android app around it
- `server`: shared road reports and live arrival sharing
- `training`: works out usual traffic from published speed measurements
- `website`: the website
- `vendor`: MapLibre GL JS and Lucide icons, under their own licences

## Data and services
The licence on this code doesn't cover the data, which stays under its owners' terms. The services are free community ones, so please be gentle with them.

- Map: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), through [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://openmaptiles.org/)
- Search: Photon by komoot. Place details: Overpass API. Directions: Valhalla, hosted by FOSSGIS
- Bus and train times: operators' own timetables, through [Transitous](https://transitous.org/sources/)
- Satellite: Esri World Imagery. Hills: Terrain Tiles
- Photos: Panoramax and Wikimedia Commons. Reviews: Mangrove
- Flights: adsb.lol, under the Open Database License. Airline names and usual routes: Virtual Radar Server's standing data
- Usual traffic: National Highways, Department for Transport, New York City and City of Chicago open data. Council borders: Office for National Statistics. Contains public sector information licensed under the Open Government Licence v3.0, and Ordnance Survey data © Crown copyright and database right

## Licence
The code is under the GNU General Public License v3.0, see `LICENSE`.

## Contact
Questions, bugs or ideas: https://github.com/piersgreat-gif/route/issues
