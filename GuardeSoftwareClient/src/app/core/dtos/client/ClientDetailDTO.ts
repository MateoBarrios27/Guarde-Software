import { LockerClientDetailDTO } from "../locker/LockerClientDetailDTO";
import { PhoneInputDto } from "../phone/PhoneInputDto";
import { SpaceRequestDetailDto } from "../rentalSpaceRequest/GetSpaceRequestDetailDto";


export interface ClientDetailDTO{

    id: number;
    rentalId?: number;
    paymentIdentifier: number;
    fullName: string;
    city: string;
    province: string;
    cuit: string;
    dni: string;
    registrationDate: Date;
    billingType?: string;
    billingTypeId?: number;

    //contact information
    email: string[];
    phones?: PhoneInputDto[];
    address: string;
    receiveCommunications: boolean;
    

    //payment and rental info
    ivaCondition: string;
    preferredPaymentMethod: string;
    increasePercentage: number;
    increaseFrequency: number;
    nextIncreaseDay: Date;
    nextPaymentDay: Date;
    balance: number;
    interestAmount?: number;
    paymentStatus: string;
    rentAmount: number;
    currentRentAmount?: number;
    totalPaid?: number;

    //locker info
    lockersList?: LockerClientDetailDTO[];
    spaceRequests?: SpaceRequestDetailDto[];
    contractedM3: number;
    notes: string;
    occupiedSpaces: number;

    // Increase data
    increaseFrequencyMonths?: number;
    isSixMonthPromotion?: boolean;
    initialAmount?: number;
    color?: string;
    comment?: string;
    commentUpdatedAt?: Date | string | null;
    departureStatus?: string | null;

    // Sólo llegan al Observador.
    lastPaymentDate?: string | null;
    currentMonthPaid?: boolean | null;
}
