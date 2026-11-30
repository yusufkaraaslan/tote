// One schedule per installed viewer, including when it is viewing another host.
const file = 'update-schedule.json';
const hour = 60 * 60 * 1000;

class UpdateSchedule {
  constructor(store, check) {
    this.store = store;
    this.check = check;
    this.preference = store.read(file);
  }

  save(preference) {
    this.store.write(file, preference);
    this.preference = preference;
  }

  setIntervalHours(intervalHours) {
    if (![6, 24].includes(intervalHours)) throw Error('Choose a supported update interval.');
    this.save({ ...this.preference, intervalHours });
    if (this.running) this.refresh();
  }

  start() {
    this.running = true;
    this.refresh(this.preference.intervalHours === 6);
  }

  refresh(checkOnStartup = false) {
    if (!this.running) return;
    clearTimeout(this.timer);
    const now = Date.now();
    const { intervalHours, lastCheckedAt } = this.preference;
    const interval = intervalHours * hour;
    let delay = lastCheckedAt + interval - now;
    if (checkOnStartup || !lastCheckedAt || lastCheckedAt > now || delay <= 0) {
      delay = interval;
      try {
        this.save({ intervalHours, lastCheckedAt: now });
        void this.check().catch(error => console.warn('Automatic desktop update:', error.message));
      } catch (error) {
        console.warn('Could not save the update schedule:', error.message);
      }
    }
    this.timer = setTimeout(() => this.refresh(), delay);
    this.timer.unref();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }
}
module.exports = { UpdateSchedule };
