
export interface LockerUpdateDTO{
    identifier: string;
    features: string;
    lockerTypeId: number;
    status: string;
    warehouseId: number;
    expectedStatus?: string;
    expectedRentalId?: number | null;
    isFreeSpace: boolean;
}