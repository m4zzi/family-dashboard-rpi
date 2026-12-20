// ============================================================
// Family Display: configuration template for a frame (a TV that shows
// photos, the clock and date, the weather and birthdays).
// Copy it next to server.js as config.js and fill in the values:
//   cp frame/config.frame.example.js config.js
// config.js is gitignored and never goes into the repo.
// ============================================================

module.exports = {
  // One iCloud shared album: https://photos.icloud.com/shared/album/<shortGUID> or the shortGUID.
  icloudAlbumUrl: 'https://photos.icloud.com/shared/album/YOUR_SHORT_GUID',

  // No calendar feeds: the TV hides the events panel and the month view.
  // Add feeds later (same form as config.example.js) and restart the service
  // to bring them back.
  calendars: [],

  weather: {
    latitude:  0.0,               // the town's latitude
    longitude: 0.0,               // the town's longitude
    city: 'Your Town',            // display name
    timezone: 'America/New_York', // IANA time zone of the TV's house
  },

  // { name: 'Display Name', month: 1-12, day: 1-31, year: 2016 }  (year optional, not displayed)
  birthdays: [
    { name: 'Alex', month: 3, day: 14 },
    { name: 'Sam', month: 10, day: 2, year: 1990 },
  ],

  photoInterval: 30000,  // ms between photos
  calendarDays:  14,
  port:          3000,

  cache: {
    photos:   60 * 60 * 1000,
    weather:  15 * 60 * 1000,
    calendar:  5 * 60 * 1000,
  },
};
