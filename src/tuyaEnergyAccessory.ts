import type { PlatformAccessory, Service } from 'homebridge';
import type { TuyaEnergyPlatform } from './platform';

export interface EnergyState {
  watts: number;
}

export class TuyaEnergyAccessory {
  private readonly informationService: Service;
  private readonly outletService: Service;
  private state: EnergyState = {
    watts: 0,
  };

  constructor(
    private readonly platform: TuyaEnergyPlatform,
    private readonly accessory: PlatformAccessory,
  ) {
    this.accessory.context.device = {
      name: this.accessory.displayName,
    };

    this.informationService = this.accessory.getService(this.platform.Service.AccessoryInformation)
      ?? this.accessory.addService(this.platform.Service.AccessoryInformation);

    this.informationService
      .setCharacteristic(this.platform.Characteristic.Manufacturer, 'Tuya')
      .setCharacteristic(this.platform.Characteristic.Model, 'Energy Monitor')
      .setCharacteristic(this.platform.Characteristic.SerialNumber, 'TBD');

    const legacyOccupancyService = this.accessory.getService(this.platform.Service.OccupancySensor);
    if (legacyOccupancyService) {
      this.accessory.removeService(legacyOccupancyService);
    }

    // Use Outlet so it appears as a regular device tile in Apple Home.
    this.outletService = this.accessory.getService(this.platform.Service.Outlet)
      ?? this.accessory.addService(this.platform.Service.Outlet);

    this.outletService.setCharacteristic(
      this.platform.Characteristic.Name,
      this.accessory.displayName,
    );

    this.outletService
      .getCharacteristic(this.platform.Characteristic.On)
      .onGet(this.handleOnGet.bind(this))
      .onSet(this.handleOnSet.bind(this));

    this.outletService
      .getCharacteristic(this.platform.Characteristic.OutletInUse)
      .onGet(this.handleOutletInUseGet.bind(this));
  }

  private handleOnGet(): boolean {
    return this.state.watts > 0;
  }

  private handleOutletInUseGet(): boolean {
    return this.state.watts > 0;
  }

  private handleOnSet(_value: unknown): void {
    // This accessory is telemetry-only; actual state comes from Tuya power readings.
  }

  updateState(nextState: EnergyState): void {
    this.state = nextState;
    const loadIsActive = this.handleOnGet();
    this.outletService.setCharacteristic(this.platform.Characteristic.On, loadIsActive);
    this.outletService.setCharacteristic(this.platform.Characteristic.OutletInUse, loadIsActive);
    this.platform.log.debug(`${this.accessory.displayName} watts=${nextState.watts}`);
  }
}
