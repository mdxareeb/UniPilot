#pragma once

/** The BLE contract shared with mobile-app/src/features/deskCompanion. */
#define DESK_SERVICE_UUID "7d9f0001-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_CONTROL_UUID "7d9f0002-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_DATA_UUID "7d9f0003-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_PROVISION_STATUS_UUID "7d9f0004-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_COMMAND_UUID "7d9f0005-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_STATE_UUID "7d9f0006-2c4a-4b8e-9f1a-6a2f0c3b5d10"
#define DESK_INFO_UUID "7d9f0007-2c4a-4b8e-9f1a-6a2f0c3b5d10"

#ifndef UNIPILOT_FW_VERSION
#define UNIPILOT_FW_VERSION "0.1.0"
#endif

static constexpr size_t MAX_PROVISION_BYTES = 4096;
static constexpr size_t PROVISION_FRAME_HEADER_BYTES = 5;
static constexpr uint8_t PROVISION_FRAME_VERSION = 0x01;
