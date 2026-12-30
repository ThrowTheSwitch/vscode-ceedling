#ifndef BRIGHTNESS_H
#define BRIGHTNESS_H

#include <stdbool.h>

int Brightness_ToDutyCycle(int percent, bool night_mode);
int Brightness_StepToward(int current, int target);

#endif
