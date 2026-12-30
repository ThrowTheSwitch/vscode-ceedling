#ifndef UART_H
#define UART_H

#include <stdint.h>

uint32_t Uart_Divisor(uint32_t clock_hz, uint32_t baud);

#endif
