// Tests run in a time zone behind UTC, wherever they run: a stored date (midnight UTC) that is
// read in local time lands on the day before, and a test can catch it. Setting TZ inside a test
// file has no effect.
module.exports = async () => {
    process.env.TZ = "America/Toronto";
};
