import type {
  API,
  DynamicPlatformPlugin,
  Logger,
  PlatformAccessory,
  PlatformConfig,
  Service,
  Characteristic,
} from 'homebridge';
import { TuyaEnergyAccessory } from './tuyaEnergyAccessory';
import { TuyaApiClient } from './tuyaApi';

export const PLATFORM_NAME = 'TuyaEnergyPlatform';
export const PLUGIN_NAME = 'homebridge-tuya-energy-monitor';

export interface TuyaEnergyPlatformConfig extends PlatformConfig {
  name?: string;
  deviceName?: string;
  clientId?: string;
  secret?: string;
  deviceId?: string;
  region?: 'us' | 'eu' | 'cn' | 'in';
  pollSeconds?: number;
}

export class TuyaEnergyPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;
  public readonly accessories: PlatformAccessory[] = [];
  private readonly accessoryHandlers = new Map<string, TuyaEnergyAccessory>();
  private pollTimer?: NodeJS.Timeout;
  private consecutivePollFailures = 0;

  constructor(
    public readonly log: Logger,
    public readonly config: TuyaEnergyPlatformConfig,
    public readonly api: API,
  ) {
    this.Service = this.api.hap.Service;
    this.Characteristic = this.api.hap.Characteristic;

    this.log.debug('Finished initializing platform:', this.config.name);

    this.api.on('didFinishLaunching', () => {
      this.log.debug('Executed didFinishLaunching callback');
      this.discoverDevices();
      this.startPolling();
    });

    this.api.on('shutdown', () => {
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
      }
    });
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.log.info('Loading accessory from cache:', accessory.displayName);
    this.accessories.push(accessory);
  }

  private discoverDevices(): void {
    const deviceName = this.config.deviceName ?? 'Tuya Energy Monitor';
    const uuid = this.api.hap.uuid.generate(`tuya-energy:${deviceName}`);
    const existingAccessory = this.accessories.find((accessory) => accessory.UUID === uuid);

    if (existingAccessory) {
      this.log.info('Restoring existing accessory from cache:', existingAccessory.displayName);
      const handler = new TuyaEnergyAccessory(this, existingAccessory);
      this.accessoryHandlers.set(existingAccessory.UUID, handler);
      return;
    }

    this.log.info('Adding new accessory:', deviceName);
    const accessory = new this.api.platformAccessory(deviceName, uuid);
    const handler = new TuyaEnergyAccessory(this, accessory);
    this.accessoryHandlers.set(accessory.UUID, handler);
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
  }

  private startPolling(): void {
    const clientId = this.config.clientId;
    const secret = this.config.secret;
    const deviceId = this.config.deviceId;
    const region = this.config.region ?? 'us';
    const pollSeconds = this.config.pollSeconds ?? 30;

    if (!clientId || !secret || !deviceId) {
      this.log.warn(
        'Tuya credentials are missing. Set clientId, secret, and deviceId in config to enable polling.',
      );
      return;
    }

    const apiClient = new TuyaApiClient({
      clientId,
      secret,
      region,
    });

    const tick = async () => {
      try {
        const reading = await apiClient.getEnergyReading(deviceId);
        this.consecutivePollFailures = 0;
        this.log.debug(
          `Polled Tuya: watts=${reading.watts}, volts=${reading.volts}, amps=${reading.amps}, kwh=${reading.kwh}`,
        );
        for (const handler of this.accessoryHandlers.values()) {
          handler.updateState({ watts: reading.watts });
        }
      } catch (error) {
        this.consecutivePollFailures += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.log.error(`Tuya polling failed (${this.consecutivePollFailures}): ${message}`);
      }
    };

    void tick();
    this.pollTimer = setInterval(() => {
      void tick();
    }, Math.max(10, pollSeconds) * 1000);
  }
}
