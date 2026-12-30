#include "Uart.h"

uint32_t Uart_Divisor(uint32_t clock_hz, uint32_t baud) {
    if (baud == 0) {
        return 0;
    }
    return clock_hz / (16 * baud);
}
