#ifndef BLINK_TASK_H
#define BLINK_TASK_H

#include <stdbool.h>

void BlinkTask_Init(void);
void BlinkTask_Run(void);
bool BlinkTask_IsLedOn(void);

#endif
