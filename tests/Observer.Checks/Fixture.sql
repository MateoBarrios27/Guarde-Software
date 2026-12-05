-- Usar únicamente en la base de prueba creada para este escenario.
IF DB_NAME() <> N'GuardeObserverCheck_20261125'
    THROW 51000, 'La prueba requiere la base GuardeObserverCheck_20261125.', 1;
GO
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
SET XACT_ABORT ON;
BEGIN TRANSACTION;

-- El inicializador histórico no contiene todavía el esquema para espacios compartidos.
IF COL_LENGTH('dbo.lockers', 'is_free_space') IS NULL
    ALTER TABLE dbo.lockers ADD is_free_space bit NOT NULL DEFAULT 0;
IF OBJECT_ID(N'dbo.rental_lockers', N'U') IS NULL
    CREATE TABLE dbo.rental_lockers (
        rental_id int NOT NULL REFERENCES dbo.rentals(rental_id),
        locker_id int NOT NULL REFERENCES dbo.lockers(locker_id),
        PRIMARY KEY (rental_id, locker_id)
    );
GO
INSERT dbo.user_types (name) VALUES ('Administrador'), ('Observador');
INSERT dbo.users (user_type_id, username, first_name)
VALUES (1, 'admin-prueba', 'Admin'), (2, 'mario-prueba', 'Mario'), (2, 'baja-prueba', 'Baja');
UPDATE dbo.users SET active = 0 WHERE user_id = 3;

INSERT dbo.payment_methods (name) VALUES ('Efectivo');
INSERT dbo.warehouses (name, address) VALUES ('Depósito Norte', 'Av. Ejemplo 4321'), ('Depósito Centro', 'Calle Ejemplo 100');
INSERT dbo.locker_types (name, m3) VALUES ('Baulera', 4.5), ('Espacio', 12.0);

DECLARE @today date = CONVERT(date, DATEADD(hour, -3, GETUTCDATE()));
DECLARE @month varchar(7) = RIGHT(CONVERT(char(10), @today, 103), 7);
DECLARE @oldMonth varchar(7) = RIGHT(CONVERT(char(10), DATEADD(month, -1, @today), 103), 7);

INSERT dbo.clients (payment_identifier, full_name, registration_date, dni, cuit, initial_amount, active, notes)
VALUES (301, 'Laura Méndez de la Torre y Fernández', DATEADD(month, -8, @today), '99000001', '27990000013', 2000000, 1, 'Llamar antes de recibir mercadería.'),
       (302, 'Martín Rosales', DATEADD(month, -8, @today), '99000002', NULL, 870000, 1, NULL),
       (303, 'Elsa Prueba de Baja', DATEADD(month, -8, @today), '99000003', NULL, 25000, 0, NULL);

INSERT dbo.rentals (client_id, start_date, increase_anchor_date, contracted_m3, active, end_date)
VALUES (1, DATEADD(month, -8, @today), DATEADD(month, 2, @today), 16.5, 1, NULL),
       (2, DATEADD(month, -8, @today), DATEADD(month, 2, @today), 16.5, 1, NULL),
       (3, DATEADD(month, -8, @today), NULL, 0, 0, DATEADD(day, -10, @today));

INSERT dbo.rental_amount_history (rental_id, start_date, amount)
VALUES (1, DATEADD(month, -8, @today), 2000000), (2, DATEADD(month, -8, @today), 870000), (3, DATEADD(month, -8, @today), 25000);

INSERT dbo.lockers (warehouse_id, locker_type_id, identifier, features, status, rental_id, is_free_space)
VALUES (1, 1, 'A-023', 'Fila 3, estante superior', 'OCUPADO', 1, 0),
       (1, 1, 'A-025', 'Puerta de chapa', 'DISPONIBLE', NULL, 0),
       (2, 1, 'B-102', NULL, 'OCUPADO', 2, 0),
       (1, 2, 'N-Patio', 'Espacio compartido', 'DISPONIBLE', NULL, 1),
       (2, 1, 'B-101', 'En reparación', 'MANTENIMIENTO', NULL, 0),
       (2, 1, 'B-103', NULL, 'DISPONIBLE', NULL, 0);

INSERT dbo.rental_lockers (rental_id, locker_id) VALUES (1, 4), (2, 4);
INSERT dbo.client_locker_history (client_id, locker_id, start_date, end_date, notes)
VALUES (1, 1, DATEADD(month, -2, @today), NULL, 'Ingreso en turno mañana'),
       (1, 4, DATEADD(month, -1, @today), NULL, NULL),
       (2, 3, DATEADD(month, -2, @today), NULL, NULL),
       (2, 4, DATEADD(month, -1, @today), NULL, NULL),
       (3, 6, DATEADD(month, -4, @today), DATEADD(day, -10, @today), NULL);

-- Igual que PaymentAllocationEngine: previous_balance arrastra el neto del mes anterior
-- (balance - paid - advanced_payment) y balance = previous_balance + interests + monthly_debits.
-- Alquiler 1: 100.000 impagos del mes anterior + 2.000.000 del mes actual = 2.100.000.
INSERT dbo.client_month_balances (rental_id, month_year, previous_balance, balance, paid, monthly_debits, allocated_rent)
VALUES (1, @oldMonth, 0, 100000, 0, 100000, 0),
       (1, @month, 100000, 2100000, 0, 2000000, 0),
       (2, @month, 0, 870000, 870777, 870000, 870000);
INSERT dbo.payments (client_id, payment_method_id, payment_date, amount)
VALUES (1, 1, DATEADD(day, -34, @today), 130000), (2, 1, @today, 870000);

INSERT dbo.phones (client_id, number, whatsapp) VALUES (1, '1122334455', 1);
INSERT dbo.emails (client_id, address)
VALUES (1, 'laura.prueba.contacto.largo@example.test');
INSERT dbo.addresses (client_id, street, city, province) VALUES (1, 'Av. Ejemplo 10', 'CABA', 'Buenos Aires');

INSERT dbo.communication_channels (name) VALUES ('Email'), ('WhatsApp');
INSERT dbo.communications (creator_user_id, title, status, is_account_statement, is_next_month_statement, error_message)
VALUES (1, 'Asunto confidencial $2100000', 'Finished', 0, 0, 'Error interno de prueba'),
       (1, 'Estado de cuenta', 'Finished', 1, 0, NULL),
       (1, 'Estado de cuenta proyectado', 'Finished', 1, 1, NULL);
INSERT dbo.communication_channel_content (communication_id, channel_id, subject, content)
VALUES (1, 1, 'Asunto reservado', '<p>Información de prueba reservada</p>'),
       (2, 1, 'Estado de cuenta', '<p>Importe de prueba</p>'),
       (3, 1, 'Estado de cuenta proyectado', '<p>Importe proyectado</p>');
INSERT dbo.communication_recipients (communication_id, client_id) VALUES (1, 1), (2, 1);
SET IDENTITY_INSERT dbo.dispatches ON;
INSERT dbo.dispatches (dispatch_id, comm_channel_content_id, client_id, dispatch_date, status, sent_content, is_test)
VALUES (1001, 1, 1, @today, 'Exitoso', 'Contenido enviado', 0),
       (1002, 1, 1, @today, 'Exitoso', 'Contenido de prueba', 1),
       (1003, 2, 1, @today, 'Exitoso', 'Saldo total', 0);
SET IDENTITY_INSERT dbo.dispatches OFF;
COMMIT TRANSACTION;
