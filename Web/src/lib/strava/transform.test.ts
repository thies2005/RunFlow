import { calculateZoneTimes, enrichActivityMetrics, mapActivityType, transformActivityData } from './transform';
import { ActivityType } from '@/lib/types';

describe('calculateZoneTimes', () => {
    // Standard zone thresholds for testing
    const defaultZoneThresholds = {
        z1: 130,
        z2: 140,
        z3: 150,
        z4: 160,
        z5: 170,
        z6: 180,
    };

    it('should calculate zones correctly for basic inputs', () => {
        const heartrates = [120, 135, 145, 155, 165, 175, 185];
        const times = [0, 5, 10, 15, 20, 25, 30];

        const result = calculateZoneTimes(heartrates, times, defaultZoneThresholds);

        expect(result).toEqual({ z1: 5, z2: 5, z3: 5, z4: 5, z5: 5, z6: 5, z7: 1 });
    });

    it('should cap duration at 30 seconds', () => {
        const heartrates = [120, 120];
        const times = [0, 20]; // 20s gap

        const result = calculateZoneTimes(heartrates, times, defaultZoneThresholds);

        expect(result.z1).toBe(21);
        expect(result.z2).toBe(0);
    });

    it('should handle small durations correctly', () => {
        const heartrates = [120, 120];
        const times = [0, 2]; // 2s gap

        const result = calculateZoneTimes(heartrates, times, defaultZoneThresholds);

        expect(result.z1).toBe(3);
    });

    it('should handle exact threshold boundaries', () => {
        const heartrates = [130, 131];
        const times = [0, 5];

        const result = calculateZoneTimes(heartrates, times, defaultZoneThresholds);

        expect(result.z1).toBe(5);
        expect(result.z2).toBe(1);
    });

    it('should handle values in Zone 7', () => {
        const heartrates = [200];
        const times = [0];

        const result = calculateZoneTimes(heartrates, times, defaultZoneThresholds);

        expect(result.z7).toBe(1);
    });

    it('should handle empty arrays', () => {
        const result = calculateZoneTimes([], [], defaultZoneThresholds);
        expect(result).toEqual({ z1: 0, z2: 0, z3: 0, z4: 0, z5: 0, z6: 0, z7: 0 });
    });

    it('should use default thresholds if not provided', () => {
        const heartrates = [50, 65, 75, 85, 92, 98, 110];
        const times = [0, 5, 10, 15, 20, 25, 30];

        const result = calculateZoneTimes(heartrates, times);

        expect(result).toEqual({ z1: 5, z2: 5, z3: 5, z4: 5, z5: 5, z6: 5, z7: 1 });
    });
});

describe('mapActivityType and Strava transform parity', () => {
    it('maps Rowing, Elliptical, and StairStepper to valid Postgres ActivityType values', () => {
        expect(mapActivityType('Rowing')).toBe(ActivityType.WORKOUT);
        expect(mapActivityType('Elliptical')).toBe(ActivityType.WORKOUT);
        expect(mapActivityType('StairStepper')).toBe(ActivityType.WORKOUT);
    });

    it('prefers sport_type over type so EBikeRide does not leak into RIDE', () => {
        const ebike = {
            id: 42,
            name: 'Morning E-Bike',
            type: 'Ride',
            sport_type: 'EBikeRide',
            start_date: '2026-10-01T08:00:00Z',
            timezone: 'UTC',
            distance: 20000,
            moving_time: 3600,
            elapsed_time: 3600,
            average_speed: 5.5,
            max_speed: 9.0,
            total_elevation_gain: 100,
            has_heartrate: false,
            average_watts: 220,
            device_watts: true,
        } as Parameters<typeof transformActivityData>[0];

        const metrics = enrichActivityMetrics({
            activity: ebike,
            user: {
                hrMax: 185, hrRest: 55, sex: 'MALE', weight: 70, birthDate: null,
                hrZone1Max: null, hrZone2Max: null, hrZone3Max: null, hrZone4Max: null, hrZone5Max: null, hrZone6Max: null,
                ftpWatts: 250,
            },
            currentHrMax: 185,
            streams: null,
        });
        const transformed = transformActivityData(ebike, metrics);
        expect(transformed.type).toBe(ActivityType.OTHER);
        expect(transformed.sportType).toBe('EBikeRide');
    });

    it('does not treat ride-title wattage as FTP when user.ftpWatts is null', () => {
        const ride = {
            id: 43,
            name: '250W Sweet Spot',
            type: 'Ride',
            sport_type: 'Ride',
            start_date: '2026-10-02T08:00:00Z',
            timezone: 'UTC',
            distance: 30000,
            moving_time: 3600,
            elapsed_time: 3600,
            average_speed: 8.3,
            max_speed: 12.0,
            total_elevation_gain: 200,
            has_heartrate: false,
        } as Parameters<typeof transformActivityData>[0];

        const metrics = enrichActivityMetrics({
            activity: ride,
            user: {
                hrMax: 185, hrRest: 55, sex: 'MALE', weight: 70, birthDate: null,
                hrZone1Max: null, hrZone2Max: null, hrZone3Max: null, hrZone4Max: null, hrZone5Max: null, hrZone6Max: null,
                ftpWatts: null,
            },
            currentHrMax: 185,
            streams: null,
        });
        expect(metrics.intensityFactor).toBeNull();
        expect(metrics.bikeTss).toBeNull();
    });
});
