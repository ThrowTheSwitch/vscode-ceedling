#include "BlinkTask.h"

static bool led_on;

void BlinkTask_Init(void) {
    led_on = false;
}

void BlinkTask_Run(void) {
    led_on = !led_on;
}

bool BlinkTask_IsLedOn(void) {
    return led_on;
}
