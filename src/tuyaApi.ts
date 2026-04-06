import crypto from 'node:crypto';

type TuyaRegion = 'us' | 'eu' | 'cn' | 'in';

interface TuyaTokenResponse {
  access_token: string;
  expire_time: number;
}

interface TuyaStatusItem {
  code: string;
  value: unknown;
}

interface TuyaResponse<T> {
  success: boolean;
  code?: number | string;
  msg?: string;
  result?: T;
}

export interface TuyaApiConfig {
  clientId: string;
  secret: string;
  region: TuyaRegion;
}

export interface TuyaEnergyReading {
  watts: number;
  volts: number;
  amps: number;
  kwh: number;
  rawStatus: TuyaStatusItem[];
}

export class TuyaApiClient {
  private accessToken = '';
  private accessTokenExpiresAt = 0;
  private readonly requestTimeoutMs = 10000;

  constructor(private readonly config: TuyaApiConfig) {}

  async getEnergyReading(deviceId: string): Promise<TuyaEnergyReading> {
    const status = await this.getDeviceStatus(deviceId);
    return {
      watts: this.extractWatts(status),
      volts: this.extractVolts(status),
      amps: this.extractAmps(status),
      kwh: this.extractKwh(status),
      rawStatus: status,
    };
  }

  private getBaseUrl(): string {
    const hostByRegion: Record<TuyaRegion, string> = {
      us: 'https://openapi.tuyaus.com',
      eu: 'https://openapi.tuyaeu.com',
      cn: 'https://openapi.tuyacn.com',
      in: 'https://openapi.tuyain.com',
    };
    return hostByRegion[this.config.region];
  }

  private async getDeviceStatus(deviceId: string): Promise<TuyaStatusItem[]> {
    const result = await this.request<TuyaStatusItem[]>(`/v1.0/devices/${deviceId}/status`, 'GET');
    return result;
  }

  private extractWatts(status: TuyaStatusItem[]): number {
    const powerItem = status.find((item) =>
      ['cur_power', 'curPower', 'power', 'va_power'].includes(item.code),
    );

    if (!powerItem) {
      return 0;
    }

    const raw = Number(powerItem.value);
    if (Number.isNaN(raw)) {
      return 0;
    }

    // Many Tuya devices return power in tenths or thousandths.
    if (raw > 100000) {
      return raw / 1000;
    }
    if (raw > 1000) {
      return raw / 10;
    }
    return raw;
  }

  private extractVolts(status: TuyaStatusItem[]): number {
    const voltageItem = status.find((item) =>
      ['cur_voltage', 'voltage'].includes(item.code),
    );
    if (!voltageItem) {
      return 0;
    }
    const raw = Number(voltageItem.value);
    if (Number.isNaN(raw)) {
      return 0;
    }
    return raw > 1000 ? raw / 10 : raw;
  }

  private extractAmps(status: TuyaStatusItem[]): number {
    const currentItem = status.find((item) =>
      ['cur_current', 'current'].includes(item.code),
    );
    if (!currentItem) {
      return 0;
    }
    const raw = Number(currentItem.value);
    if (Number.isNaN(raw)) {
      return 0;
    }
    if (raw > 1000) {
      return raw / 1000;
    }
    if (raw > 100) {
      return raw / 100;
    }
    return raw;
  }

  private extractKwh(status: TuyaStatusItem[]): number {
    const energyItem = status.find((item) =>
      ['add_ele', 'total_forward_energy', 'total_energy'].includes(item.code),
    );
    if (!energyItem) {
      return 0;
    }
    const raw = Number(energyItem.value);
    if (Number.isNaN(raw)) {
      return 0;
    }
    if (raw > 100000) {
      return raw / 1000;
    }
    if (raw > 1000) {
      return raw / 100;
    }
    return raw;
  }

  private async ensureAccessToken(): Promise<void> {
    const now = Date.now();
    if (this.accessToken && now < this.accessTokenExpiresAt) {
      return;
    }

    const timestamp = now.toString();
    const path = '/v1.0/token?grant_type=1';
    const method = 'GET';
    const body = '';
    const bodyHash = this.sha256(body);
    const stringToSign = `${method}\n${bodyHash}\n\n${path}`;
    const signPayload = `${this.config.clientId}${timestamp}${stringToSign}`;
    const sign = this.hmacSha256Upper(signPayload, this.config.secret);

    const response = await this.withRetry(() => this.fetchWithTimeout(`${this.getBaseUrl()}${path}`, {
      method,
      headers: {
        client_id: this.config.clientId,
        t: timestamp,
        sign_method: 'HMAC-SHA256',
        sign,
      },
    }));

    if (!response.ok) {
      throw new Error(`Tuya token request failed with HTTP ${response.status}`);
    }

    const data = (await response.json()) as TuyaResponse<TuyaTokenResponse>;
    if (!data.success || !data.result) {
      throw new Error(`Tuya token request failed [${data.code ?? 'unknown'}]: ${data.msg ?? 'unknown error'}`);
    }

    this.accessToken = data.result.access_token;
    // Refresh a little early.
    this.accessTokenExpiresAt = now + (data.result.expire_time - 60) * 1000;
  }

  private async request<T>(path: string, method: 'GET' | 'POST', body = ''): Promise<T> {
    await this.ensureAccessToken();
    const timestamp = Date.now().toString();
    const bodyHash = this.sha256(body);
    const stringToSign = `${method}\n${bodyHash}\n\n${path}`;
    const signPayload = `${this.config.clientId}${this.accessToken}${timestamp}${stringToSign}`;
    const sign = this.hmacSha256Upper(signPayload, this.config.secret);

    const response = await this.withRetry(() => this.fetchWithTimeout(`${this.getBaseUrl()}${path}`, {
      method,
      headers: {
        client_id: this.config.clientId,
        access_token: this.accessToken,
        t: timestamp,
        sign_method: 'HMAC-SHA256',
        sign,
        'Content-Type': 'application/json',
      },
      body: method === 'POST' ? body : undefined,
    }));

    if (!response.ok) {
      throw new Error(`Tuya request failed with HTTP ${response.status}`);
    }

    const data = (await response.json()) as TuyaResponse<T>;
    if (!data.success || data.result === undefined) {
      throw new Error(`Tuya API request failed [${data.code ?? 'unknown'}]: ${data.msg ?? 'unknown error'}`);
    }

    return data.result;
  }

  private sha256(value: string): string {
    return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private hmacSha256Upper(value: string, secret: string): string {
    return crypto.createHmac('sha256', secret).update(value, 'utf8').digest('hex').toUpperCase();
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    const maxAttempts = 2;
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt >= maxAttempts || !this.isRetryableNetworkError(error)) {
          break;
        }
      }
    }

    throw lastError;
  }

  private async fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      return await fetch(url, {
        ...options,
        signal: controller.signal,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Network request failed for ${url}: ${message}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  private isRetryableNetworkError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    const lower = message.toLowerCase();
    return lower.includes('fetch failed')
      || lower.includes('network request failed')
      || lower.includes('timed out')
      || lower.includes('econnreset')
      || lower.includes('etimedout')
      || lower.includes('enotfound')
      || lower.includes('eai_again');
  }
}
